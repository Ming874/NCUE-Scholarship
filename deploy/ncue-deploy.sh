#!/usr/bin/env bash
# 拉取式部署代理（pull-based CD）——由 cron 每分鐘執行，不需要開放任何入站連線。
#
#   GitHub Actions：main 通過 CI → 建置映像推到 GHCR（:main、:sha-xxxxxxx）
#   本腳本：發現 :main 的 digest 變了 → 切換容器 → 等健康檢查 → 失敗自動回滾並通知
#
# 用法：
#   ncue-deploy.sh            檢查並部署新版（cron 用）
#   ncue-deploy.sh status     顯示目前／前一版／被擋下的版本
#   ncue-deploy.sh rollback   切回前一版，並把目前版本標記為壞版本（直到下一個 commit 才會再部署）
#   ncue-deploy.sh pin <ref>  部署指定映像（例如 ghcr.io/…:sha-1a2b3c4），用於指定版本回滾
#   ncue-deploy.sh stop       停止並移除容器（例如暫時切回 PM2）；記得先移除 cron 以免下一分鐘又被部署
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"
# shellcheck source=/dev/null
source "$APP_DIR/deploy.conf"
: "${IMAGE_REPO:?deploy.conf 缺少 IMAGE_REPO}" "${STORAGE_DIR:?deploy.conf 缺少 STORAGE_DIR}"
CHANNEL="${CHANNEL:-main}"
WEB_PORT="${WEB_PORT:-3000}"
SMOKE_PATHS="${SMOKE_PATHS:-/api/health /}"
# cron 的 PATH 沒有 nvm：pm2 與它需要的 node 都在 PM2_BIN 同一個目錄
[ -n "${PM2_BIN:-}" ] && PATH="$(dirname "$PM2_BIN"):$PATH"

STATE_DIR="$APP_DIR/.state"
mkdir -p "$STATE_DIR"
exec 9>"$STATE_DIR/lock"
flock -n 9 || exit 0   # 上一輪還在跑（例如正在等健康檢查）

log() { printf '[%s] %s\n' "$(date '+%F %T')" "$*"; }
state() { cat "$STATE_DIR/$1" 2>/dev/null || true; }

notify() {
	[ -n "${DISCORD_WEBHOOK_URL:-}" ] || return 0
	python3 -c 'import json,sys; print(json.dumps({"username": "ncue-deploy", "content": sys.argv[1], "allowed_mentions": {"parse": []}}))' "$1" \
		| curl -fsS -m 10 -H 'Content-Type: application/json' -d @- "$DISCORD_WEBHOOK_URL" >/dev/null || true
}

compose() {
	IMAGE="$1" STORAGE_DIR="$STORAGE_DIR" WEB_PORT="$WEB_PORT" \
		docker compose -f "$APP_DIR/compose.yml" -p ncue-scholarship "${@:2}"
}

# 容器 healthy 之後再打幾個真實頁面：/ 會讀資料庫，可抓到環境變數或網路設定錯誤
smoke_ok() {
	local p code
	for p in $SMOKE_PATHS; do
		code="$(curl -s -o /dev/null -m 15 -w '%{http_code}' "http://127.0.0.1:${WEB_PORT}${p}" || true)"
		if [ "$code" != 200 ]; then
			log "冒煙測試失敗：$p → ${code:-無回應}"
			return 1
		fi
	done
}

pm2_online() {
	[ -n "${PM2_APP:-}" ] && command -v pm2 >/dev/null || return 1
	pm2 jlist 2>/dev/null | python3 -c 'import json,sys; n=sys.argv[1]; sys.exit(0 if any(p["name"] == n and p["pm2_env"]["status"] == "online" for p in json.load(sys.stdin)) else 1)' "$PM2_APP"
}

revision_of() {
	docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$1" 2>/dev/null | cut -c1-7
}

# 切換到指定映像；健康檢查失敗就回到原本的版本（第一次切換則回到 PM2）
switch_to() {
	local target="$1" reason="$2" current version from_pm2=0
	current="$(state current)"
	version="$(revision_of "$target")"
	log "部署 ${version:-?}（$reason）：$target"
	if [ -z "$current" ] && pm2_online; then
		log "首次切換：先停止 PM2 程序 $PM2_APP 以釋出 ${WEB_PORT} 埠"
		pm2 stop "$PM2_APP" >/dev/null
		from_pm2=1
	fi

	if compose "$target" up -d --wait --wait-timeout 120 web && smoke_ok; then
		[ -n "$current" ] && [ "$current" != "$target" ] && echo "$current" > "$STATE_DIR/previous"
		echo "$target" > "$STATE_DIR/current"
		if [ "$from_pm2" = 1 ]; then
			# 移除並存檔，重開機後 PM2 才不會又搶 3000 埠（容器由 docker 的 restart 政策負責開機啟動）
			pm2 delete "$PM2_APP" >/dev/null && pm2 save >/dev/null
			log "已從 PM2 切換到容器，PM2 程序已移除"
		fi
		log "完成 ${version:-?}"
		notify "✅ 獎學金平台已部署 \`${version:-?}\`（$reason）"
		docker image prune -f >/dev/null 2>&1 || true
		return 0
	fi

	log "健康檢查失敗 ${version:-?}，最近日誌："
	compose "$target" logs --tail 40 web || true
	echo "$target" > "$STATE_DIR/bad"
	if [ "$from_pm2" = 1 ]; then
		compose "$target" down >/dev/null 2>&1 || true
		if pm2 restart "$PM2_APP" >/dev/null; then
			log "已切回 PM2"
			notify "❌ 獎學金平台 \`${version:-?}\` 容器健康檢查失敗，已切回原本的 PM2"
		else
			log "PM2 也無法啟動，服務中斷"
			notify "🚨 獎學金平台 \`${version:-?}\` 部署失敗且 PM2 無法啟動，請立即處理"
		fi
	elif [ -n "$current" ] && compose "$current" up -d --wait --wait-timeout 120 web && smoke_ok; then
		log "已回滾到 $(revision_of "$current")"
		notify "❌ 獎學金平台 \`${version:-?}\` 健康檢查失敗，已自動回滾到 \`$(revision_of "$current")\`"
	else
		log "回滾失敗或沒有前一版，服務可能中斷"
		notify "🚨 獎學金平台 \`${version:-?}\` 部署失敗且無法回滾，請立即處理"
	fi
	return 1
}

case "${1:-deploy}" in
	status)
		echo "current : $(state current) ($(revision_of "$(state current)"))"
		echo "previous: $(state previous)"
		echo "bad     : $(state bad)"
		compose "$(state current)" ps 2>/dev/null || true
		;;
	rollback)
		prev="$(state previous)"
		[ -n "$prev" ] || { echo "沒有前一版可回滾" >&2; exit 1; }
		cur="$(state current)"
		switch_to "$prev" "手動回滾"
		[ -n "$cur" ] && echo "$cur" > "$STATE_DIR/bad"
		# 回滾後「前一版」就是剛被擋下的版本，清掉以免再次 rollback 時又切回去（要指定版本請用 pin）
		rm -f "$STATE_DIR/previous"
		;;
	pin)
		ref="${2:?用法：ncue-deploy.sh pin <image ref>}"
		docker pull -q "$ref" >/dev/null
		switch_to "$(docker image inspect --format '{{index .RepoDigests 0}}' "$ref")" "手動指定"
		;;
	deploy)
		# 映像未變時 docker pull 只比對 manifest，不會重新下載；網路暫時失敗就等下一分鐘
		if ! docker pull -q "$IMAGE_REPO:$CHANNEL" >/dev/null 2>&1; then
			# 映像尚未發佈、或 GHCR 套件仍是私有時每分鐘都會失敗：每小時記一次就好
			last="$(stat -c %Y "$STATE_DIR/pull-failed" 2>/dev/null || echo 0)"
			if [ $(( $(date +%s) - last )) -ge 3600 ]; then
				log "無法拉取 $IMAGE_REPO:$CHANNEL（尚未發佈或套件非公開；每分鐘重試，此訊息每小時一次）"
				touch "$STATE_DIR/pull-failed"
			fi
			exit 0
		fi
		rm -f "$STATE_DIR/pull-failed"
		latest="$(docker image inspect --format '{{index .RepoDigests 0}}' "$IMAGE_REPO:$CHANNEL")"
		[ "$latest" = "$(state current)" ] && exit 0
		[ "$latest" = "$(state bad)" ] && exit 0   # 已判定為壞版本，等下一個 commit
		switch_to "$latest" "自動部署 $CHANNEL"
		;;
	stop)
		cur="$(state current)"
		compose "${cur:-none}" down   # down 不需要真實映像，但 compose 仍要求 IMAGE 有值
		rm -f "$STATE_DIR/current"
		;;
	*)
		echo "未知指令：$1" >&2
		exit 2
		;;
esac
