#!/usr/bin/env bash
# Checks that this server can run the alert service. Run it as the user the
# service will run as, then copy the output.
# It changes nothing, and prints no address, key, name or path.

# Asked first, so that the rest runs unattended. The address holds a password.
gemini_url=
read -rs -p 'GEMINI_MCP_URL (hidden, press Enter to skip): ' gemini_url
if [ -t 0 ]; then echo >&2; fi

# From here on, no error text: it could name a host or a path.
exec 2>/dev/null

tmp=$(mktemp -d) || { echo 'temporary folder: failed'; exit 1; }
trap 'rm -rf "$tmp"' EXIT
trap 'exit 130' HUP INT TERM
mkdir "$tmp/empty"

export DISABLE_AUTOUPDATER=1

now_ms() { echo $(($(date +%s%N) / 1000000)); }

seconds_since() {
  local ms=$(($(now_ms) - $1))
  echo "$((ms / 1000)).$((ms % 1000 / 100)) s"
}

# Prints only the version number, whatever else the program says.
version_of() {
  command -v "$1" >/dev/null || { echo missing; return; }
  local version
  version=$(timeout -k 5 30 "$1" --version </dev/null | grep -oE 'v?[0-9]+\.[0-9]+\.[0-9]+' | head -n 1)
  echo "${version:-failed}"
}

check_source() {
  local id=$1 marker=$2 url=$3 start status code posts
  start=$(now_ms)
  status=$(curl -q -sS -g -L -m 15 -A 'Mozilla/5.0 (compatible; alert)' \
    -o "$tmp/page" -w '%{http_code}' "$url")
  code=$?
  if [ "$code" -eq 28 ]; then
    echo "source $id: failed, timeout"
  elif [ "$status" != 200 ] && [ "$status" != 000 ]; then
    echo "source $id: failed, HTTP $status"
  elif [ "$code" -ne 0 ]; then
    echo "source $id: failed, no connection (curl $code)"
  else
    posts=$(grep -oF "$marker" "$tmp/page" | wc -l)
    if [ "$posts" -gt 0 ]; then
      echo "source $id: ok $(seconds_since "$start"), $((posts)) posts"
    else
      echo "source $id: failed, no posts"
    fi
  fi
  rm -f "$tmp/page"
}

# The same flags the service will use. The API key variables are dropped because
# the service won't have them: it must work with the signed-in plan.
check_claude() {
  command -v claude >/dev/null || { echo 'claude answer: failed'; return; }
  local start code
  start=$(now_ms)
  (
    cd "$tmp/empty" || exit 1
    printf 'Reply with ok true' |
      env -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN timeout -k 5 30 claude -p \
        --model claude-haiku-5-5 --effort low --max-budget-usd 0.02 \
        --system-prompt 'Answer in the requested format.' \
        --tools "" --strict-mcp-config --setting-sources "" --no-session-persistence \
        --json-schema '{"type":"object","properties":{"ok":{"type":"boolean"}},"required":["ok"],"additionalProperties":false}' \
        --output-format json
  ) >"$tmp/claude" 2>&1
  code=$?
  if [ "$code" -eq 0 ] && grep -qE '"is_error": *false' "$tmp/claude" &&
    grep -qE '"subtype": *"success"' "$tmp/claude"; then
    echo "claude answer: ok $(seconds_since "$start")"
  elif grep -qiE 'not logged in|/login|invalid api key|authentication_error|oauth token|"api_error_status": *401' "$tmp/claude"; then
    echo 'claude answer: not signed in'
  elif grep -qiE 'usage limit|hit your [a-z0-9 -]*limit|limit reached|rate.?limit_error|"api_error_status": *429' "$tmp/claude"; then
    echo 'claude answer: usage limit'
  else
    echo 'claude answer: failed'
  fi
}

check_gemini() {
  if [ -z "$gemini_url" ]; then
    echo 'gemini answer: skipped'
    return
  fi
  local url start status code
  url=${gemini_url//\\/\\\\}
  url=${url//\"/\\\"}
  start=$(now_ms)
  # The address goes in on standard input, so it never shows in the process list.
  status=$(printf 'url = "%s"\n' "$url" |
    curl -q -sS -g -L -m 60 -K - -o "$tmp/gemini" -w '%{http_code}' \
      -H 'Content-Type: application/json' \
      -H 'Accept: application/json, text/event-stream' \
      --data '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"ask_gemini","arguments":{"prompt":"Reply with ok","system_instruction":"Answer with one word.","model":"gemini-3.5-flash-lite","temperature":0,"max_output_tokens":2000}}}')
  code=$?
  case $status in
    401 | 403 | 404) echo 'gemini answer: refused' ;;
    429 | 503) echo 'gemini answer: busy' ;;
    200)
      if [ "$code" -ne 0 ]; then
        echo 'gemini answer: failed'
      elif grep -qE '"isError": *true' "$tmp/gemini"; then
        if grep -qiE 'high demand|overloaded|rate.?limit|quota|RESOURCE_EXHAUSTED|UNAVAILABLE' "$tmp/gemini"; then
          echo 'gemini answer: busy'
        else
          echo 'gemini answer: failed'
        fi
      elif grep -qE '"result"' "$tmp/gemini" && grep -qE '"text": *"' "$tmp/gemini"; then
        echo "gemini answer: ok $(seconds_since "$start")"
      else
        echo 'gemini answer: failed'
      fi
      ;;
    *) echo 'gemini answer: failed' ;;
  esac
}

echo "node: $(version_of node)"

for channel in lelotsenzura hallelbittonrosen moriahdoron israel1 newsil N12chat ynetalerts abualiexpress; do
  check_source "$channel" tgme_widget_message_wrap "https://t.me/s/$channel"
done
check_source ynet-site '<item>' 'https://www.ynet.co.il/Integration/StoryRss1854.xml'
check_source reuters '<item>' 'https://news.google.com/rss/search?q=site:reuters.com+(Israel+OR+Israeli)+when:1d&hl=en-US&gl=US&ceid=US:en'

echo "claude: $(version_of claude)"
check_claude
check_gemini
