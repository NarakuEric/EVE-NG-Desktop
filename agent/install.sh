#!/usr/bin/env bash
# EVE-NG Desktop capture agent 安装 / 卸载脚本（在 EVE-NG 主机上以 root 执行）
#   bash install.sh             安装并启动
#   bash install.sh --uninstall 卸载（恢复 Apache 配置并停止服务）
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "请使用 root 运行本脚本" >&2
  exit 1
fi

DIR="$(cd "$(dirname "$0")" && pwd)"
BIN=/usr/local/bin/eve-capture-agent
UNIT=/etc/systemd/system/eve-capture-agent.service
CONF=/etc/apache2/conf-available/capture-web.conf
VHOST="$(readlink -f /etc/apache2/sites-available/eveng-ssl.conf)"
INCLUDE_LINE='        IncludeOptional /etc/apache2/conf-available/capture-web.conf'

if [ "${1:-}" = "--uninstall" ]; then
  systemctl disable --now eve-capture-agent.service >/dev/null 2>&1 || true
  rm -f "$UNIT" "$BIN" "$CONF"
  systemctl daemon-reload >/dev/null 2>&1 || true
  if [ -f "$VHOST" ] && grep -q "conf-available/capture-web.conf" "$VHOST"; then
    python3 - "$VHOST" <<'PY'
import sys
p = sys.argv[1]
lines = open(p, encoding='utf-8').read().splitlines(True)
lines = [line for line in lines if 'conf-available/capture-web.conf' not in line]
open(p, 'w', encoding='utf-8').writelines(lines)
PY
    apache2ctl configtest && systemctl reload apache2
  fi
  echo "capture-agent 已卸载"
  exit 0
fi

[ -f "$DIR/eve-capture-agent.py" ] || { echo "缺少 $DIR/eve-capture-agent.py" >&2; exit 1; }
[ -f "$DIR/capture-web.conf" ] || { echo "缺少 $DIR/capture-web.conf" >&2; exit 1; }
[ -f "$DIR/eve-capture-agent.service" ] || { echo "缺少 $DIR/eve-capture-agent.service" >&2; exit 1; }

install -m 755 "$DIR/eve-capture-agent.py" "$BIN"
install -m 644 "$DIR/eve-capture-agent.service" "$UNIT"
systemctl daemon-reload
systemctl enable eve-capture-agent.service >/dev/null 2>&1 || true
systemctl restart eve-capture-agent.service

install -m 644 "$DIR/capture-web.conf" "$CONF"
if [ -f "$VHOST" ] && ! grep -q "conf-available/capture-web.conf" "$VHOST"; then
  cp -a "$VHOST" "/root/eveng-ssl.conf.bak.$(date +%Y%m%d%H%M%S)"
  python3 - "$VHOST" "$INCLUDE_LINE" <<'PY'
import sys
path, line = sys.argv[1], sys.argv[2]
text = open(path, encoding='utf-8').read()
if 'conf-available/capture-web.conf' not in text:
    idx = text.rfind('</VirtualHost>')
    if idx < 0:
        raise SystemExit('未找到 </VirtualHost>，无法插入 capture-web 反代配置')
    text = text[:idx] + line + '\n' + text[idx:]
    open(path, 'w', encoding='utf-8').write(text)
PY
fi

apache2ctl configtest
systemctl reload apache2
sleep 1
systemctl is-active eve-capture-agent.service
ss -ltnp 2>/dev/null | grep -q '127.0.0.1:8898' && echo "capture-agent 已监听 127.0.0.1:8898"
echo "安装完成：/api/capture-web/ 已反代到 127.0.0.1:8898"
