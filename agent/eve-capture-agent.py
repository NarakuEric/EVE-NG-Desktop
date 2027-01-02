#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
EVE-NG Desktop capture agent

在 EVE-NG 主机上以 root 运行，仅监听 127.0.0.1:8898，由 Apache 同源反代
 /api/capture-web/ 暴露给桌面端。职责：
  - 校验 EVE 登录 Cookie（转发到本机 https://127.0.0.1/api/auth 验证）
  - 按 lab UUID / 节点 id / 接口 id 定位正在运行的节点对应的 tap（vun...）
  - 单接口抓包：每个会话一个 tcpdump 进程，完整报文写入本机 pcap 并经 WebSocket 推送
  - 全局抓包：单进程复用 AF_PACKET socket 监听实验全部运行中 tap，tcpdump -ddd 编译的
    cBPF 在内核态过滤，零 tcpdump 子进程，适合数百端口的大规模实验
  - 支持 BPF 抓包过滤器、pcap 导出与报文重放

只依赖 Python 3 标准库与系统 tcpdump。协议（相对 /api/capture-web 前缀）：
  GET    /v1/health
  GET    /v1/taps?labId=<uuid>
  POST   /v1/capture          {"labId","labPath","nodeId","nodeName","ifaceId","ifaceName","filter"}
  POST   /v1/global/start     {"labId","labPath","filter"}
  DELETE /v1/capture/<id>
  GET    /v1/capture/<id>/pcap
  GET    /ws/capture/<id>     WebSocket: {type:start|packets|end}
  POST   /v1/capture/<id>/replay               {"data","nodeId?","ifaceId?"}
"""

import argparse
import base64
import ctypes
import errno
import hashlib
import json
import os
import queue
import re
import selectors
import signal
import socket
import ssl
import struct
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

VERSION = "1.5.0"
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
TCPDUMP = "/usr/bin/tcpdump"
DATA_DIR = "/var/tmp/eve-capture-agent"
LIVE_SNAPLEN = 0              # 0 = 实时推送完整报文（深度解析 / 追踪流 / 重放需要完整字节）
MAX_SESSIONS = 8
MAX_GLOBAL_SESSIONS = 1       # 全局抓包独占全部 tap，同时只允许一个
GLOBAL_READ_BATCH = 48        # 单个 tap 单次就绪最多连续收取的包数，防止高频口饿死其它 tap
PCAP_KEEP_SECONDS = 900       # 停止后保留 pcap 便于导出
MAX_SUB_QUEUE = 3000          # 每个 WebSocket 订阅者的待发包队列上限
SO_ATTACH_FILTER = 26         # Linux: 把 cBPF 程序挂到 AF_PACKET socket，在内核态过滤

WRAPPERS = {
    "iol_wrapper",
    "qemu_wrapper",
    "docker_wrapper",
    "dynamips_wrapper",
    "vpcs_wrapper",
}

SESSIONS = {}
SESSIONS_LOCK = threading.RLock()
AUTH_CACHE = {}
AUTH_LOCK = threading.Lock()


def log(message):
    sys.stderr.write("[capture-agent %s] %s\n" % (time.strftime("%H:%M:%S"), message))
    sys.stderr.flush()


# --------------------------------------------------------------------------
# EVE 登录校验
# --------------------------------------------------------------------------

def eve_auth_ok(cookie_header):
    cookie_header = (cookie_header or "").strip()
    if not cookie_header:
        return False
    key = hashlib.sha256(cookie_header.encode("utf-8", "replace")).hexdigest()
    now = time.time()
    with AUTH_LOCK:
        cached = AUTH_CACHE.get(key)
        if cached and cached > now:
            return True
    ok = False
    try:
        req = urllib.request.Request(
            "https://127.0.0.1/api/auth",
            headers={"Cookie": cookie_header, "Accept": "application/json"},
        )
        ctx = ssl._create_unverified_context()
        with urllib.request.urlopen(req, timeout=6, context=ctx) as resp:
            body = json.loads(resp.read().decode("utf-8", "replace"))
            ok = resp.status == 200 and isinstance(body, dict) and body.get("status") == "success"
    except Exception:
        ok = False
    with AUTH_LOCK:
        if len(AUTH_CACHE) > 512:
            AUTH_CACHE.clear()
        AUTH_CACHE[key] = now + (25 if ok else 3)
    return ok


# --------------------------------------------------------------------------
# tap 解析
# --------------------------------------------------------------------------

def _read_proc_args(pid):
    with open("/proc/%s/cmdline" % pid, "rb") as f:
        raw = f.read()
    if b"/opt/unetlab/wrappers/" not in raw:
        return None
    args = [part.decode("utf-8", "replace") for part in raw.split(b"\0") if part]
    if not args:
        return None
    exe = os.path.basename(args[0])
    if exe not in WRAPPERS:
        return None
    return exe, args


def _wrapper_cwd(pid):
    cwd = os.readlink("/proc/%s/cwd" % pid)
    m = re.match(r"^/opt/unetlab/tmp/(\d+)/([0-9a-fA-F-]+)/(\d+)$", cwd)
    if not m:
        return None
    return int(m.group(1)), m.group(2).lower(), int(m.group(3))


def _arg_after(args, flag):
    try:
        index = args.index(flag)
    except ValueError:
        return None
    if index + 1 >= len(args):
        return None
    try:
        return int(args[index + 1])
    except ValueError:
        return None


def _wrapper_info(pid):
    """返回运行中 wrapper 的信息：tenant / uuid / node / wrapper / lab_num / qemu taps"""
    try:
        parsed = _read_proc_args(pid)
        if not parsed:
            return None
        exe, args = parsed
        cwd = _wrapper_cwd(pid)
        if not cwd:
            return None
        tenant, lab_uuid, node_id = cwd
        lab_num = None
        qemu_taps = []
        vpcs_tap = ""
        if exe == "qemu_wrapper":
            qemu_taps = re.findall(r"ifname=(vun\d{12})", " ".join(args))
            if qemu_taps:
                try:
                    lab_num = int(qemu_taps[0][3:6])
                except ValueError:
                    lab_num = None
        elif exe == "vpcs_wrapper":
            # VPCS: vpcs_wrapper ... -- -m 1 -i 1 -e -d vun0070003001ff
            m_tap = re.search(r"-d\s+(vun[0-9a-f]{12})", " ".join(args))
            if m_tap:
                vpcs_tap = m_tap.group(1)
                try:
                    lab_num = int(vpcs_tap[3:6])
                except ValueError:
                    lab_num = None
        if lab_num is None:
            lab_num = _arg_after(args, "-L")
        arg_tenant = _arg_after(args, "-T")
        if arg_tenant is not None and arg_tenant != tenant:
            tenant = arg_tenant
        if lab_num is None:
            return None
        return {
            "pid": int(pid),
            "wrapper": exe,
            "tenant": tenant,
            "labId": lab_uuid,
            "labNum": lab_num,
            "nodeId": node_id,
            "qemuTaps": qemu_taps,
            "vpcsTap": vpcs_tap,
        }
    except Exception:
        return None


def scan_wrappers():
    infos = []
    seen = set()
    try:
        entries = os.listdir("/proc")
    except OSError:
        return infos
    for name in entries:
        if not name.isdigit():
            continue
        info = _wrapper_info(name)
        if info:
            key = (info["labId"], info["labNum"], info["tenant"], info["nodeId"], info["wrapper"])
            if key in seen:
                continue
            seen.add(key)
            infos.append(info)
    return infos


def tap_name(lab_num, tenant, node_id, iface_id):
    """EVE Pro 7.4 实测：vun + lab(3位十进制) + tenant(4位) + node(3位十六进制) + ifaceId(2位十六进制)

    QEMU / IOL 的 tap 中 node 段是十六进制节点号，例如节点 #24 -> 018；
    VPCS 的 vun...ff 由 wrapper 直接提供，不走这里。
    """
    return "vun%03d%04d%03x%02x" % (int(lab_num), int(tenant), int(node_id), int(iface_id))


def resolve_tap(lab_id, node_id, iface_id):
    lab_id = str(lab_id or "").lower()
    errors = []
    for info in scan_wrappers():
        if info["labId"] != lab_id or info["nodeId"] != int(node_id):
            continue
        if info.get("vpcsTap"):
            if int(iface_id) != 0:
                errors.append("VPCS 节点只有一个接口（id 0）")
                continue
            tap = info["vpcsTap"]
            if not os.path.exists("/sys/class/net/" + tap):
                errors.append("tap %s 不存在，节点可能未启动" % tap)
                continue
            return tap, info
        tap = tap_name(info["labNum"], info["tenant"], info["nodeId"], iface_id)
        if info["qemuTaps"] and tap not in info["qemuTaps"]:
            errors.append("接口 id %s 不在 QEMU 节点的 tap 列表中（%s）" % (iface_id, ", ".join(info["qemuTaps"][:4])))
            continue
        if not os.path.exists("/sys/class/net/" + tap):
            errors.append("tap %s 不存在，节点可能未启动或接口未创建" % tap)
            continue
        return tap, info
    detail = errors[0] if errors else "未找到运行中的节点 wrapper（请确认节点已启动）"
    return None, detail


def list_lab_taps(lab_id):
    lab_id = str(lab_id or "").lower()
    result = []
    try:
        links = set(os.listdir("/sys/class/net"))
    except OSError:
        links = set()
    for info in scan_wrappers():
        if info["labId"] != lab_id:
            continue
        prefix = "vun%03d%04d%03x" % (info["labNum"], info["tenant"], info["nodeId"])
        taps = []
        if info.get("vpcsTap"):
            name = info["vpcsTap"]
            taps.append({"ifaceId": 0, "name": name, "up": os.path.exists("/sys/class/net/" + name)})
        else:
            if info["qemuTaps"]:
                candidates = sorted(set(info["qemuTaps"]))
            else:
                candidates = sorted(name for name in links if name.startswith(prefix) and len(name) == 15)
            for name in candidates:
                suffix = name[-2:]
                try:
                    iface_id = int(suffix, 16)
                except ValueError:
                    continue
                taps.append({"ifaceId": iface_id, "name": name, "up": os.path.exists("/sys/class/net/" + name)})
        result.append(
            {
                "nodeId": info["nodeId"],
                "wrapper": info["wrapper"],
                "labNum": info["labNum"],
                "tenant": info["tenant"],
                "taps": taps,
            }
        )
    result.sort(key=lambda item: item["nodeId"])
    return result


# --------------------------------------------------------------------------
# 应用内抓包扩展：报文重放
# --------------------------------------------------------------------------

def run_cmd(args, timeout=6):
    try:
        proc = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
        return proc.returncode, (proc.stdout or "") + (proc.stderr or "")
    except Exception as exc:  # noqa: BLE001
        return 127, str(exc)


def tap_send(tap, frame):
    s = socket.socket(socket.AF_PACKET, socket.SOCK_RAW)
    s.bind((tap, 0))
    try:
        return s.send(frame)
    finally:
        s.close()


def handle_replay(session, payload):
    if session is None:
        return 404, {"ok": False, "message": "抓包会话不存在"}
    raw = payload.get("data")
    if not isinstance(raw, str) or not raw:
        return 400, {"ok": False, "message": "缺少要重放的报文数据"}
    try:
        frame = base64.b64decode(raw, validate=True)
    except Exception:
        return 400, {"ok": False, "message": "报文数据不是有效的 base64"}
    if len(frame) < 14 or len(frame) > 65535:
        return 400, {"ok": False, "message": "报文长度无效（%d 字节）" % len(frame)}
    target_node = payload.get("nodeId")
    target_if = payload.get("ifaceId")
    tap = session.tap
    node_id = 0
    iface_id = 0
    if target_node not in (None, "", 0, "0") and target_if not in (None, "", -1):
        try:
            node_id = int(target_node)
            iface_id = int(target_if)
        except (TypeError, ValueError):
            return 400, {"ok": False, "message": "重放目标接口参数无效"}
        resolved, info = resolve_tap(session.lab_id, node_id, iface_id)
        if not resolved:
            return 404, {"ok": False, "message": "无法定位重放目标接口：%s" % info}
        tap = resolved
    if not os.path.exists("/sys/class/net/" + tap):
        return 404, {"ok": False, "message": "目标接口 %s 不存在（节点可能已停止）" % tap}
    try:
        sent = tap_send(tap, frame)
    except OSError as exc:
        return 500, {"ok": False, "message": "重放失败：%s" % exc}
    log("replay %d bytes to %s (node=%s iface=%s)" % (sent, tap, node_id or "-", iface_id if node_id else "-"))
    return 200, {
        "ok": True,
        "data": {"sent": sent, "tap": tap, "nodeId": node_id or session.node_id, "ifaceId": iface_id if node_id else session.iface_id},
    }


# --------------------------------------------------------------------------
# WebSocket 实现（服务端足够用的最小 RFC6455）
# --------------------------------------------------------------------------

class WSConn:
    def __init__(self, sock):
        self.sock = sock
        self.lock = threading.Lock()
        self.closed = False

    def _send_raw(self, opcode, payload=b""):
        if self.closed:
            return False
        header = bytearray([0x80 | opcode])
        length = len(payload)
        if length < 126:
            header.append(length)
        elif length < 65536:
            header.append(126)
            header.extend(struct.pack("!H", length))
        else:
            header.append(127)
            header.extend(struct.pack("!Q", length))
        frame = bytes(header) + payload
        with self.lock:
            try:
                self.sock.sendall(frame)
                return True
            except OSError:
                self.closed = True
                return False

    def send_json(self, obj):
        try:
            payload = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        except Exception:
            return False
        return self._send_raw(1, payload)

    def send_pong(self, payload):
        return self._send_raw(10, payload)

    def send_close(self, code=1000, reason=""):
        if self.closed:
            return
        try:
            payload = struct.pack("!H", code) + reason.encode("utf-8")[:120]
        except Exception:
            payload = b""
        self._send_raw(8, payload)
        self.closed = True
        try:
            self.sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        try:
            self.sock.close()
        except OSError:
            pass

    def recv_exact(self, count):
        buf = bytearray()
        while len(buf) < count and not self.closed:
            chunk = self.sock.recv(count - len(buf))
            if not chunk:
                raise ConnectionError("closed")
            buf.extend(chunk)
        return bytes(buf)

    def read_loop(self, on_close):
        try:
            while not self.closed:
                head = self.recv_exact(2)
                if len(head) < 2:
                    break
                opcode = head[0] & 0x0F
                masked = bool(head[1] & 0x80)
                length = head[1] & 0x7F
                if length == 126:
                    length = struct.unpack("!H", self.recv_exact(2))[0]
                elif length == 127:
                    length = struct.unpack("!Q", self.recv_exact(8))[0]
                if length > 1024 * 1024:
                    break
                mask = self.recv_exact(4) if masked else b""
                payload = self.recv_exact(length) if length else b""
                if masked and payload:
                    payload = bytes(byte ^ mask[i % 4] for i, byte in enumerate(payload))
                if opcode == 8:  # close
                    self.send_close(1000)
                    break
                if opcode == 9:  # ping
                    self.send_pong(payload)
                # 其它帧（文本/二进制/控制）忽略
        except Exception:
            pass
        finally:
            if not self.closed:
                self.closed = True
                try:
                    self.sock.close()
                except OSError:
                    pass
            try:
                on_close()
            except Exception:
                pass


class Subscriber:
    def __init__(self, ws):
        self.ws = ws
        self.queue = queue.Queue(maxsize=MAX_SUB_QUEUE)
        self.dropped = 0


# --------------------------------------------------------------------------
# 抓包会话
# --------------------------------------------------------------------------

def read_exact(stream, count):
    chunks = []
    remaining = count
    while remaining > 0:
        chunk = stream.read(remaining)
        if not chunk:
            break
        chunks.append(chunk)
        remaining -= len(chunk)
    return b"".join(chunks)


class CaptureSession:
    def __init__(self, lab_id, lab_path, node_id, node_name, iface_id, iface_name, tap, wrapper, capture_filter=""):
        self.id = uuid.uuid4().hex[:12]
        self.lab_id = lab_id
        self.lab_path = lab_path
        self.node_id = node_id
        self.node_name = node_name
        self.iface_id = iface_id
        self.iface_name = iface_name
        self.tap = tap
        self.wrapper = wrapper
        self.started_at = time.time()
        self.pcap_path = os.path.join(DATA_DIR, "%s.pcap" % self.id)
        self.lock = threading.RLock()
        self.subscribers = []
        self.proc = None
        self.packets = 0
        self.bytes = 0
        self.sql = 0
        self.stop_requested = False
        self.ended = False
        self.ended_at = 0.0
        self.end_reason = ""
        self.capture_filter = capture_filter

    def public_info(self):
        return {
            "id": self.id,
            "labId": self.lab_id,
            "labPath": self.lab_path,
            "nodeId": self.node_id,
            "nodeName": self.node_name,
            "ifaceId": self.iface_id,
            "ifaceName": self.iface_name,
            "tap": self.tap,
            "wrapper": self.wrapper,
            "startedAt": self.started_at,
            "liveSnaplen": LIVE_SNAPLEN,
            "filter": self.capture_filter,
        }

    def stats(self):
        with self.lock:
            return {
                "packets": self.packets,
                "bytes": self.bytes,
                "subscribers": len(self.subscribers),
                "ended": self.ended,
            }

    def add_subscriber(self, ws):
        sub = Subscriber(ws)
        with self.lock:
            self.subscribers.append(sub)
            ended = self.ended
            reason = self.end_reason
        return sub, ended, reason

    def remove_subscriber(self, sub):
        with self.lock:
            if sub in self.subscribers:
                self.subscribers.remove(sub)

    def broadcast(self, item):
        with self.lock:
            subscribers = list(self.subscribers)
        for sub in subscribers:
            if sub.ws.closed:
                continue
            try:
                sub.queue.put_nowait(item)
            except queue.Full:
                sub.dropped += 1
                try:
                    sub.queue.get_nowait()
                    sub.queue.put_nowait(item)
                except Exception:
                    pass

    def broadcast_packet(self, packet):
        with self.lock:
            self.packets += 1
            self.bytes += packet["len"]
            subscribers = list(self.subscribers)
        for sub in subscribers:
            if sub.ws.closed:
                continue
            try:
                sub.queue.put_nowait(packet)
            except queue.Full:
                sub.dropped += 1
                try:
                    sub.queue.get_nowait()
                    sub.queue.put_nowait(packet)
                except Exception:
                    pass

    def finish(self, reason):
        with self.lock:
            if self.ended:
                return
            self.ended = True
            self.ended_at = time.time()
            self.end_reason = reason or "已停止"
            stats = {
                "packets": self.packets,
                "bytes": self.bytes,
                "dropped": sum(sub.dropped for sub in self.subscribers),
            }
            subscribers = list(self.subscribers)
        end_event = {"type": "end", "reason": self.end_reason, "stats": stats}
        for sub in subscribers:
            if sub.ws.closed:
                continue
            try:
                sub.queue.put_nowait(end_event)
            except queue.Full:
                try:
                    sub.queue.get_nowait()
                    sub.queue.put_nowait(end_event)
                except Exception:
                    pass
        log("session %s ended: %s (%s packets)" % (self.id, self.end_reason, stats["packets"]))


def stop_session(session, reason="已停止", wait=2.0):
    session.stop_requested = True
    proc = session.proc
    if proc and proc.poll() is None:
        try:
            proc.terminate()
        except OSError:
            pass
        deadline = time.time() + wait
        while proc.poll() is None and time.time() < deadline:
            time.sleep(0.05)
        if proc.poll() is None:
            try:
                proc.kill()
            except OSError:
                pass
    session.finish(reason)


def reader_thread(session, stderr_box):
    proc = session.proc
    stdout = proc.stdout
    pcap_file = None
    reason = "抓包进程结束"
    try:
        header = read_exact(stdout, 24)
        if len(header) < 24:
            reason = "tcpdump 启动失败：" + (stderr_box["text"][-300:] or "未知错误")
            return
        with open(session.pcap_path, "wb") as fp:
            fp.write(header)
        pcap_file = open(session.pcap_path, "ab", buffering=0)
        while True:
            record_header = read_exact(stdout, 16)
            if len(record_header) < 16:
                break
            ts_sec, ts_usec, incl_len, orig_len = struct.unpack("<IIII", record_header)
            if incl_len > 256 * 1024:
                reason = "tcpdump 输出了异常长度的报文（%d）" % incl_len
                break
            data = read_exact(stdout, incl_len)
            if len(data) < incl_len:
                break
            pcap_file.write(record_header)
            pcap_file.write(data)
            preview = data if LIVE_SNAPLEN <= 0 else data[:LIVE_SNAPLEN]
            session.broadcast_packet(
                {
                    "n": session.packets + 1,
                    "ts": round(ts_sec + ts_usec / 1000000.0, 6),
                    "ts_sec": ts_sec,
                    "ts_usec": ts_usec,
                    "len": orig_len,
                    "cap": len(preview),
                    "data": base64.b64encode(preview).decode("ascii"),
                }
            )
        if not session.stop_requested:
            tail = (stderr_box["text"] or "").strip().splitlines()
            if tail:
                reason = "tcpdump 退出：" + tail[-1][:200]
        else:
            reason = "已停止"
    except Exception as exc:  # noqa: BLE001
        reason = "读取抓包流失败：%s" % exc
    finally:
        if pcap_file is not None:
            try:
                pcap_file.close()
            except OSError:
                pass
        try:
            stdout.close()
        except Exception:
            pass
        try:
            if proc.poll() is None:
                proc.terminate()
                proc.wait(timeout=1)
        except Exception:
            pass
        session.finish(reason)


# --------------------------------------------------------------------------
# 全局抓包：单进程复用多个 AF_PACKET socket + cBPF 内核态过滤
# --------------------------------------------------------------------------

class _SockFilter(ctypes.Structure):
    _fields_ = [
        ("code", ctypes.c_ushort),
        ("jt", ctypes.c_ubyte),
        ("jf", ctypes.c_ubyte),
        ("k", ctypes.c_uint),
    ]


class _SockFprog(ctypes.Structure):
    _fields_ = [
        ("len", ctypes.c_ushort),
        ("filter", ctypes.POINTER(_SockFilter)),
    ]


def compile_cbpf(expr):
    """用 tcpdump -ddd 把 BPF 文本编译为 Linux cBPF；返回 (arr, fprog, insns)，需由调用方保活至 setsockopt 完成"""
    expr = (expr or "").strip()
    if not expr:
        return None, None, 0
    if len(expr) > 400 or any(ord(ch) < 32 for ch in expr):
        raise ValueError("抓包过滤器 (BPF) 过长或包含非法字符")
    try:
        out = subprocess.check_output(
            [TCPDUMP, "-ddd", expr], stderr=subprocess.PIPE, timeout=5
        ).decode("utf-8", "replace")
    except Exception as exc:
        detail = str(exc)
        if isinstance(exc, subprocess.CalledProcessError):
            err_text = (exc.stderr or exc.output or b"").decode("utf-8", "replace").strip()
            lines = err_text.splitlines()
            detail = lines[-1] if lines else "编译失败"
        raise ValueError("抓包过滤器 (BPF) 无效：%s" % detail[:160])
    lines = [ln.strip() for ln in out.splitlines() if ln.strip()]
    if not lines:
        raise ValueError("抓包过滤器 (BPF) 编译结果为空")
    try:
        count = int(lines[0])
        nums = [int(tok) for ln in lines[1:] for tok in ln.split()]
    except ValueError:
        raise ValueError("抓包过滤器 (BPF) 编译结果异常")
    if count <= 0 or len(nums) != count * 4:
        raise ValueError("抓包过滤器 (BPF) 编译结果异常")
    arr = (_SockFilter * count)(
        *[_SockFilter(nums[i], nums[i + 1], nums[i + 2], nums[i + 3]) for i in range(0, count * 4, 4)]
    )
    return arr, _SockFprog(count, arr), count


class GlobalCaptureSession(CaptureSession):
    """实验级全局抓包会话：复用 HTTP / WebSocket / pcap / 重放协议"""

    def __init__(self, lab_id, lab_path, capture_filter="", setup_ms=0):
        super().__init__(lab_id, lab_path, 0, "整个实验", 0, "所有接口", "", "global", capture_filter)
        self.global_mode = True
        self.tap_entries = []
        self.errors = []
        self.setup_ms = setup_ms
        self.selector = None
        self.sockets = []
        self.pcap_file = None

    def public_info(self):
        info = super().public_info()
        info.update(
            {
                "global": True,
                "tapCount": len(self.tap_entries),
                "taps": [entry["tap"] for entry in self.tap_entries],
                "setupMs": self.setup_ms,
                "errors": list(self.errors),
            }
        )
        return info

    def stats(self):
        stats = super().stats()
        stats.update({"global": True, "tapCount": len(self.tap_entries)})
        return stats

    def flush_pcap(self):
        with self.lock:
            fp = self.pcap_file
            if fp is not None and not fp.closed:
                try:
                    fp.flush()
                except OSError:
                    pass

    def finish(self, reason):
        self.stop_requested = True
        sel = self.selector
        self.selector = None
        if sel is not None:
            try:
                sel.close()
            except Exception:
                pass
        for sock in self.sockets:
            try:
                sock.close()
            except OSError:
                pass
        self.sockets = []
        fp = self.pcap_file
        self.pcap_file = None
        if fp is not None:
            try:
                fp.flush()
            except OSError:
                pass
            try:
                fp.close()
            except OSError:
                pass
        super().finish(reason)


def global_reader_thread(session):
    pcap_file = session.pcap_file
    sel = session.selector
    reason = "已停止"
    try:
        while not session.stop_requested:
            try:
                events = sel.select(timeout=0.1)
            except (OSError, ValueError):
                break
            for key, _ in events:
                sock = key.fileobj
                meta = key.data
                for _ in range(GLOBAL_READ_BATCH):
                    try:
                        frame, _ = sock.recvfrom(65536)
                    except BlockingIOError:
                        break
                    except OSError as exc:
                        if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                            break
                        # 个别 tap 处于 down / 已销毁时只摘除该接口，不影响整个实验的全局抓包
                        try:
                            sel.unregister(sock)
                        except Exception:
                            pass
                        try:
                            sock.close()
                        except OSError:
                            pass
                        if sock in session.sockets:
                            session.sockets.remove(sock)
                        with session.lock:
                            session.tap_entries = [e for e in session.tap_entries if e["tap"] != meta["tap"]]
                        session.errors.append("%s: %s" % (meta["tap"], exc))
                        log("global %s dropped tap %s: %s" % (session.id, meta["tap"], exc))
                        break
                    if not frame:
                        break
                    now = time.time()
                    ts_sec = int(now)
                    ts_usec = int((now - ts_sec) * 1000000)
                    length = len(frame)
                    try:
                        pcap_file.write(struct.pack("<IIII", ts_sec, ts_usec, length, length))
                        pcap_file.write(frame)
                        with session.lock:
                            n = session.packets + 1
                        if n % 256 == 0:
                            pcap_file.flush()
                    except OSError as exc:
                        reason = "写入 pcap 失败：%s" % exc
                        session.stop_requested = True
                        break
                    # 一包一推送，携带来源节点 / 接口，桌面端据此展示来源并驱动线缆流光
                    session.broadcast_packet(
                        {
                            "n": n,
                            "ts": round(now, 6),
                            "ts_sec": ts_sec,
                            "ts_usec": ts_usec,
                            "len": length,
                            "cap": length,
                            "data": base64.b64encode(frame).decode("ascii"),
                            "nodeId": meta["nodeId"],
                            "ifaceId": meta["ifaceId"],
                            "tap": meta["tap"],
                        }
                    )
                if session.stop_requested:
                    break
    except Exception as exc:  # noqa: BLE001
        if not session.stop_requested:
            reason = "全局采集异常：%s" % exc
    finally:
        session.finish(reason)


def start_global_capture(payload):
    lab_id = str(payload.get("labId") or "").strip().lower()
    lab_path = str(payload.get("labPath") or "")
    if not lab_id:
        return 400, {"ok": False, "message": "缺少 labId"}
    raw_filter = payload.get("filter")
    capture_filter = raw_filter.strip() if isinstance(raw_filter, str) else ""
    t0 = time.time()
    with SESSIONS_LOCK:
        if any(getattr(s, "global_mode", False) and not s.ended for s in SESSIONS.values()):
            return 409, {"ok": False, "message": "已有正在运行的全局抓包会话，请先停止"}
        if sum(1 for s in SESSIONS.values() if not s.ended) >= MAX_SESSIONS:
            return 429, {"ok": False, "message": "并发抓包会话已达上限（%d）" % MAX_SESSIONS}
    try:
        bpf_arr, bpf_prog, bpf_insns = compile_cbpf(capture_filter)
    except ValueError as exc:
        return 400, {"ok": False, "message": str(exc)}
    # 一次扫描运行中 wrapper，展开该实验所有可用 tap
    entries = []
    seen = set()
    for node in list_lab_taps(lab_id):
        for iface in node.get("taps", []):
            name = iface.get("name")
            if not name or not iface.get("up") or name in seen:
                continue
            seen.add(name)
            entries.append({"tap": name, "nodeId": node["nodeId"], "ifaceId": iface["ifaceId"]})
    if not entries:
        return 400, {"ok": False, "message": "该实验没有运行中的节点接口（请先启动节点）"}
    session = GlobalCaptureSession(lab_id, lab_path, capture_filter, 0)
    try:
        pcap_file = open(session.pcap_path, "wb", buffering=65536)
        pcap_file.write(struct.pack("<IHHiIII", 0xA1B2C3D4, 2, 4, 0, 0, 65535, 1))
        session.pcap_file = pcap_file
        sel = selectors.DefaultSelector()
        session.selector = sel
        for entry in entries:
            sock = None
            try:
                sock = socket.socket(socket.AF_PACKET, socket.SOCK_RAW, socket.ntohs(3))
                sock.bind((entry["tap"], 0))
                sock.setblocking(False)
                # bpf_prog 内指针指向 bpf_arr，两者在函数结束前保持引用
                if bpf_prog is not None:
                    sock.setsockopt(socket.SOL_SOCKET, SO_ATTACH_FILTER, bytes(bpf_prog))
                sel.register(sock, selectors.EVENT_READ, data=entry)
                session.sockets.append(sock)
            except OSError as exc:
                session.errors.append("%s: %s" % (entry["tap"], exc))
                if sock is not None:
                    try:
                        sock.close()
                    except OSError:
                        pass
        if not session.sockets:
            session.finish("无法打开任何抓包接口")
            return 500, {"ok": False, "message": "无法打开任何 tap 接口：" + "; ".join(session.errors[:3])}
        failed_taps = set(err.split(":", 1)[0] for err in session.errors)
        session.tap_entries = [e for e in entries if e["tap"] not in failed_taps]
    except Exception as exc:  # noqa: BLE001
        session.finish("启动全局抓包失败")
        return 500, {"ok": False, "message": "启动全局抓包失败：%s" % exc}
    session.setup_ms = int((time.time() - t0) * 1000)
    threading.Thread(target=global_reader_thread, args=(session,), daemon=True).start()
    with SESSIONS_LOCK:
        SESSIONS[session.id] = session
    log(
        "global started %s lab=%s taps=%d bpf=%d setup=%dms"
        % (session.id, lab_id, len(session.tap_entries), bpf_insns, session.setup_ms)
    )
    return 200, {"ok": True, "data": session.public_info()}


def stderr_thread(stream, box):
    try:
        while True:
            chunk = stream.read(1024)
            if not chunk:
                break
            box["text"] += chunk.decode("utf-8", "replace")
            if len(box["text"]) > 4000:
                box["text"] = box["text"][-4000:]
    except Exception:
        pass


def start_capture(payload):
    lab_id = str(payload.get("labId") or "").strip().lower()
    node_id = payload.get("nodeId")
    iface_id = payload.get("ifaceId")
    try:
        node_id = int(node_id)
        iface_id = int(iface_id)
    except (TypeError, ValueError):
        return 400, {"ok": False, "message": "参数无效：nodeId / ifaceId 必须是数字"}
    if not lab_id:
        return 400, {"ok": False, "message": "缺少 labId"}
    raw_filter = payload.get("filter")
    capture_filter = raw_filter.strip() if isinstance(raw_filter, str) else ""
    if len(capture_filter) > 400 or any(ord(ch) < 32 for ch in capture_filter):
        return 400, {"ok": False, "message": "抓包过滤器 (BPF) 过长或包含非法字符"}
    if capture_filter:
        rc, out = run_cmd([TCPDUMP, "-d", capture_filter], timeout=4)
        if rc != 0:
            lines = [ln.strip() for ln in out.splitlines() if ln.strip()]
            message = lines[-1] if lines else "语法错误"
            return 400, {"ok": False, "message": "抓包过滤器 (BPF) 无效：%s" % message[:160]}
    with SESSIONS_LOCK:
        active = [s for s in SESSIONS.values() if not s.ended]
        if len(active) >= MAX_SESSIONS:
            return 429, {"ok": False, "message": "并发抓包会话已达上限（%d）" % MAX_SESSIONS}
    tap, info = resolve_tap(lab_id, node_id, iface_id)
    if not tap:
        return 404, {"ok": False, "message": "无法定位抓包接口：%s" % info}
    if not os.path.exists(TCPDUMP):
        return 500, {"ok": False, "message": "EVE 主机缺少 tcpdump"}
    session = CaptureSession(
        lab_id=lab_id,
        lab_path=str(payload.get("labPath") or ""),
        node_id=node_id,
        node_name=str(payload.get("nodeName") or ""),
        iface_id=iface_id,
        iface_name=str(payload.get("ifaceName") or ""),
        tap=tap,
        wrapper=info.get("wrapper", ""),
        capture_filter=capture_filter,
    )
    cmd = [
        TCPDUMP,
        "-i",
        tap,
        "-U",
        "-n",
        "--immediate-mode",
        "-s",
        "0",
        "-w",
        "-",
    ]
    if capture_filter:
        cmd.append(capture_filter)
    try:
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=0)
    except Exception as exc:  # noqa: BLE001
        return 500, {"ok": False, "message": "启动 tcpdump 失败：%s" % exc}
    session.proc = proc
    stderr_box = {"text": ""}
    threading.Thread(target=stderr_thread, args=(proc.stderr, stderr_box), daemon=True).start()
    threading.Thread(target=reader_thread, args=(session, stderr_box), daemon=True).start()
    with SESSIONS_LOCK:
        SESSIONS[session.id] = session
    log("started %s tap=%s node=%s iface=%s" % (session.id, tap, node_id, iface_id))
    return 200, {"ok": True, "data": session.public_info()}


# --------------------------------------------------------------------------
# HTTP Handler
# --------------------------------------------------------------------------

class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "EveCaptureAgent/" + VERSION

    def log_message(self, fmt, *args):
        # 降低访问日志噪声，仅打印错误
        if args and len(args) >= 2 and str(args[1]).startswith(("4", "5")):
            log("%s %s %s" % (self.address_string(), self.command, self.path))

    def _send_json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        try:
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass

    def _auth(self):
        cookie = self.headers.get("Cookie", "")
        if not eve_auth_ok(cookie):
            self._send_json(401, {"ok": False, "error": "unauthorized", "message": "EVE 登录会话无效或已过期"})
            return False
        return True

    def _read_body(self):
        try:
            length = int(self.headers.get("Content-Length") or "0")
        except ValueError:
            length = 0
        if length <= 0:
            return {}
        if length > 1024 * 1024:
            return None
        try:
            return json.loads(self.rfile.read(length).decode("utf-8", "replace"))
        except Exception:
            return None

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)
        if path == "/v1/health":
            if not self._auth():
                return
            tcpdump_ok = os.path.exists(TCPDUMP)
            version = ""
            if tcpdump_ok:
                try:
                    out = subprocess.run([TCPDUMP, "--version"], capture_output=True, timeout=4)
                    version = (out.stdout or out.stderr).decode("utf-8", "replace").splitlines()[0][:80]
                except Exception:
                    version = ""
            with SESSIONS_LOCK:
                active = sum(1 for s in SESSIONS.values() if not s.ended)
            self._send_json(
                200,
                {
                    "ok": True,
                    "version": VERSION,
                    "tcpdump": tcpdump_ok,
                    "tcpdumpVersion": version,
                    "activeSessions": active,
                    "liveSnaplen": LIVE_SNAPLEN,
                    "features": {
                        "filter": True,
                        "fullPacket": True,
                        "replay": True,
                        "global": True,
                        "kernelBpf": True,
                    },
                },
            )
            return
        if path == "/v1/taps":
            if not self._auth():
                return
            lab_id = (query.get("labId") or [""])[0]
            self._send_json(200, {"ok": True, "data": list_lab_taps(lab_id)})
            return
        m = re.match(r"^/v1/capture/([0-9a-f]+)/pcap$", path)
        if m:
            if not self._auth():
                return
            self._stream_pcap(m.group(1))
            return
        if path == "/v1/global/status":
            if not self._auth():
                return
            with SESSIONS_LOCK:
                globals_ = [s for s in SESSIONS.values() if getattr(s, "global_mode", False) and not s.ended]
            self._send_json(
                200,
                {
                    "ok": True,
                    "data": [
                        {"id": s.id, "labId": s.lab_id, "tapCount": len(s.tap_entries), "stats": s.stats()}
                        for s in globals_
                    ],
                },
            )
            return
        m = re.match(r"^/v1/capture/([0-9a-f]+)$", path)
        if m:
            if not self._auth():
                return
            session = SESSIONS.get(m.group(1))
            if not session:
                self._send_json(404, {"ok": False, "message": "抓包会话不存在"})
                return
            self._send_json(200, {"ok": True, "data": session.public_info(), "stats": session.stats()})
            return
        m = re.match(r"^/ws/capture/([0-9a-f]+)$", path)
        if m:
            self._handle_ws(m.group(1))
            return
        self._send_json(404, {"ok": False, "message": "not found"})

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        if (
            path != "/v1/capture"
            and path != "/v1/global/start"
            and not re.match(r"^/v1/capture/[0-9a-f]+/replay$", path)
        ):
            self._send_json(404, {"ok": False, "message": "not found"})
            return
        if not self._auth():
            return
        payload = self._read_body()
        if payload is None or not isinstance(payload, dict):
            self._send_json(400, {"ok": False, "message": "请求体不是有效 JSON"})
            return
        if path == "/v1/capture":
            code, body = start_capture(payload)
            self._send_json(code, body)
            return
        if path == "/v1/global/start":
            code, body = start_global_capture(payload)
            self._send_json(code, body)
            return
        m = re.match(r"^/v1/capture/([0-9a-f]+)/replay$", path)
        session = SESSIONS.get(m.group(1))
        if session is None:
            self._send_json(404, {"ok": False, "message": "抓包会话不存在"})
            return
        code, body = handle_replay(session, payload)
        self._send_json(code, body)

    def do_DELETE(self):
        parsed = urllib.parse.urlparse(self.path)
        m = re.match(r"^/v1/capture/([0-9a-f]+)$", parsed.path)
        if not m:
            self._send_json(404, {"ok": False, "message": "not found"})
            return
        if not self._auth():
            return
        session = SESSIONS.get(m.group(1))
        if not session:
            self._send_json(404, {"ok": False, "message": "抓包会话不存在"})
            return
        stop_session(session)
        self._send_json(200, {"ok": True, "data": session.stats()})

    def _stream_pcap(self, sid):
        session = SESSIONS.get(sid)
        if not session:
            self._send_json(404, {"ok": False, "message": "抓包会话不存在"})
            return
        if hasattr(session, "flush_pcap"):
            session.flush_pcap()
        try:
            size = os.path.getsize(session.pcap_path)
        except OSError:
            size = 0
        if size <= 0:
            self._send_json(404, {"ok": False, "message": "还没有抓包数据"})
            return
        try:
            self.send_response(200)
            self.send_header("Content-Type", "application/vnd.tcpdump.pcap")
            self.send_header(
                "Content-Disposition",
                'attachment; filename="eve-capture-%s.pcap"' % sid,
            )
            self.send_header("Content-Length", str(size))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            with open(session.pcap_path, "rb") as fp:
                remaining = size
                while remaining > 0:
                    chunk = fp.read(min(65536, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass

    def _handle_ws(self, sid):
        if self.headers.get("Upgrade", "").lower() != "websocket":
            self._send_json(400, {"ok": False, "message": "expected websocket upgrade"})
            return
        if not self._auth():
            return
        session = SESSIONS.get(sid)
        if not session:
            self._send_json(404, {"ok": False, "message": "抓包会话不存在"})
            return
        key = self.headers.get("Sec-WebSocket-Key", "")
        if not key:
            self._send_json(400, {"ok": False, "message": "missing Sec-WebSocket-Key"})
            return
        accept = base64.b64encode(hashlib.sha1((key + WS_GUID).encode("ascii")).digest()).decode("ascii")
        try:
            self.connection.sendall(
                (
                    "HTTP/1.1 101 Switching Protocols\r\n"
                    "Upgrade: websocket\r\n"
                    "Connection: Upgrade\r\n"
                    "Sec-WebSocket-Accept: %s\r\n\r\n" % accept
                ).encode("ascii")
            )
        except OSError:
            return
        self.close_connection = True
        ws = WSConn(self.connection)
        sub, ended, reason = session.add_subscriber(ws)
        try:
            ws.send_json({"type": "start", "session": session.public_info()})
            if ended:
                ws.send_json({"type": "end", "reason": reason or "已停止", "stats": session.stats()})
                ws.send_close(1000)
                return
            reader = threading.Thread(
                target=ws.read_loop,
                args=(lambda: session.remove_subscriber(sub),),
                daemon=True,
            )
            reader.start()
            self._ws_sender(ws, session, sub)
        finally:
            session.remove_subscriber(sub)
            with session.lock:
                has_subscriber = len(session.subscribers) > 0
                ended = session.ended
            if not has_subscriber and not ended:
                # 客户端异常退出 / 崩溃时 WS 断开，自动停止 tcpdump，避免会话占满上限
                stop_session(session, "抓包客户端已断开")
            if not ws.closed:
                ws.send_close(1000)

    def _ws_sender(self, ws, session, sub):
        while not ws.closed:
            try:
                item = sub.queue.get(timeout=0.25)
            except queue.Empty:
                if session.ended:
                    try:
                        item = sub.queue.get_nowait()
                    except queue.Empty:
                        ws.send_json(
                            {"type": "end", "reason": session.end_reason or "已停止", "stats": session.stats()}
                        )
                        ws.send_close(1000)
                        return
                else:
                    continue
            if isinstance(item, dict) and item.get("type") == "end":
                ws.send_json(item)
                ws.send_close(1000)
                return
            batch = [item]
            started = time.time()
            finish = None
            while len(batch) < 120 and time.time() - started < 0.06:
                try:
                    nxt = sub.queue.get_nowait()
                except queue.Empty:
                    break
                if isinstance(nxt, dict) and nxt.get("type") == "end":
                    finish = nxt
                    break
                batch.append(nxt)
            if not ws.send_json({"type": "packets", "items": batch}):
                return
            if finish:
                ws.send_json(finish)
                ws.send_close(1000)
                return


# --------------------------------------------------------------------------
# 清理线程 / 主入口
# --------------------------------------------------------------------------

def cleanup_loop():
    while True:
        time.sleep(30)
        now = time.time()
        with SESSIONS_LOCK:
            for sid, session in list(SESSIONS.items()):
                if not session.ended and not session.subscribers and session.started_at and now - session.started_at > 90:
                    # 客户端异常退出且 WS 断开未被感知时，兜底停止会话
                    stop_session(session, "无订阅者自动停止")
                if session.ended and session.ended_at and now - session.ended_at > PCAP_KEEP_SECONDS:
                    SESSIONS.pop(sid, None)
                    try:
                        os.remove(session.pcap_path)
                    except OSError:
                        pass


def main():
    parser = argparse.ArgumentParser(description="EVE-NG Desktop capture agent")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8898)
    args = parser.parse_args()

    os.makedirs(DATA_DIR, mode=0o700, exist_ok=True)
    # 清理上次进程遗留的 pcap 文件
    try:
        for name in os.listdir(DATA_DIR):
            if name.endswith(".pcap"):
                os.remove(os.path.join(DATA_DIR, name))
    except OSError:
        pass
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    server.daemon_threads = True

    def shutdown(signum, _frame):
        log("signal %s received, stopping" % signum)
        with SESSIONS_LOCK:
            for session in list(SESSIONS.values()):
                if not session.ended:
                    stop_session(session, "agent 正在停止", wait=1.0)
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGINT, shutdown)
    threading.Thread(target=cleanup_loop, daemon=True).start()
    log("listening on %s:%d (version %s)" % (args.host, args.port, VERSION))
    try:
        server.serve_forever()
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
