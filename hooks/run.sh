#!/bin/sh
# Locate a Node.js >= 18 binary and run the oh-my-agy hook, with a fast pure-POSIX UDS daemon
# path for lifecycle events. Avoids external dir-splitting, version-sorting, and non-POSIX test flags.
# Override with OMAGY_NODE=/absolute/path/to/node or disable daemon with OMAGY_HOOK_DAEMON=0.
_s0="$0"
while :; do
  case "$_s0" in
    *\\*) _s0="${_s0%%\\*}/${_s0#*\\}" ;;
    *) break ;;
  esac
done
case "$_s0" in
  */*) DIR="${_s0%/*}" ;;
  *) DIR="." ;;
esac
case "$DIR" in
  ""|.|..|../*|*/..|*/../*|*/.|*/./*) DIR=$(cd "${DIR:-.}" && pwd) ;;
  ./*)
    if [ -n "${PWD:-}" ]; then DIR="${PWD%/}/${DIR#./}"; else DIR=$(cd "$DIR" && pwd); fi
    ;;
  [!/]*) DIR=$(cd "$DIR" && pwd) ;;
esac

_ev="${1:-}"
_use_daemon=0
_spawn_daemon=0
_host_arg=""
_guard_scope=""
_rt_dir=""
_sock_dir=""
_sock=""

case "$_ev" in
  session-start|pre-invocation|user-prompt-submit|pre-tool-use|post-tool-use|subagent-start|subagent-stop|pre-compact|post-compact|stop)
    _use_daemon=1
    ;;
esac

if [ "$_use_daemon" -eq 1 ]; then
  _idx=0
  _prev=""
  for _a in "$@"; do
    _idx=$((_idx + 1))
    [ "$_idx" -eq 1 ] && continue
    if [ "$_prev" = "--host" ]; then
      case "$_a" in
        claude|codex|antigravity) _host_arg="$_a" ;;
        *) _use_daemon=0; break ;;
      esac
      _prev=""
      continue
    fi
    if [ "$_prev" = "--guard-scope" ]; then
      case "$_a" in
        write|planning|all) _guard_scope="$_a" ;;
        *) _use_daemon=0; break ;;
      esac
      _prev=""
      continue
    fi
    case "$_a" in
      --host=claude|--host=codex|--host=antigravity) _host_arg="${_a#--host=}" ;;
      --host) _prev="--host" ;;
      --guard-scope=write|--guard-scope=planning|--guard-scope=all) _guard_scope="${_a#--guard-scope=}" ;;
      --guard-scope) _prev="--guard-scope" ;;
      *) _use_daemon=0; break ;;
    esac
  done
  [ -n "$_prev" ] && _use_daemon=0
fi

if [ "$_use_daemon" -eq 1 ]; then
  if [ "${OMAGY_HOOK_DAEMON:-}" = "0" ] \
    || [ "${OMAGY_MAP:-}" = "0" ] \
    || [ -n "${WINDIR:-}${MSYSTEM:-}${COMSPEC:-}" ] \
    || [ -n "${OMAGY_ROOT:-}${OMAGY_STATE_ROOT:-}${OMAGY_WORKSPACE:-}${OMAGY_MAP_CHARS:-}${OMAGY_STALE_MS:-}${OMAGY_MAX_NUDGES:-}${OMAGY_IDLE_COOLDOWN_SECONDS:-}${OMAGY_PLUGIN_ROOT:-}${OMAGY_DESKTOP_HUD:-}${OMAGY_CODEX_VERSION:-}${OMAGY_SELFTEST:-}${OMAGY_NODE:-}${OMAGY_SKIP_SYSTEM_NODE:-}" ] \
    || { [ -n "${OMAGY_RUNTIME_DIR:-}" ] && [ "${OMAGY_HOOK_DAEMON:-}" != "1" ]; } \
    || { [ -n "${OMAGY_BUNDLE_DIR:-}" ] && [ "${OMAGY_BUNDLE_DIR%/}" != "${DIR%/hooks}" ]; } \
    || { [ -n "${PLUGIN_ROOT:-}" ] && [ "${PLUGIN_ROOT%/}" != "${DIR%/hooks}" ]; } \
    || [ ! -f "$DIR/omagy-daemon.mjs" ]; then
    _use_daemon=0
  elif ! command -v curl >/dev/null 2>&1 \
    || ! command -v cksum >/dev/null 2>&1 \
    || ! command -v id >/dev/null 2>&1 \
    || ! command -v ls >/dev/null 2>&1; then
    _use_daemon=0
  fi
fi

_cksum_key() {
  _ck=$(printf '%s\n%s\n%s\n%s' "$1" "$2" "$3" "$4" | cksum 2>/dev/null)
  case "$_ck" in
    ""|*[!0-9\ \	]*) _key=""; return 1 ;;
  esac
  _ck_old_ifs="$IFS"
  IFS=' 	'
  set -f
  set -- $_ck
  set +f
  IFS="$_ck_old_ifs"
  _key="${1:-}_${2:-}"
  case "$_key" in
    [0-9]*_[0-9]*) return 0 ;;
    *) _key=""; return 1 ;;
  esac
}

_utf8_byte_len() {
  _ubl_had=0
  if [ "${LC_ALL+set}" = "set" ]; then _ubl_had=1; _ubl_old="$LC_ALL"; fi
  LC_ALL=C
  _ubl_n="${#1}"
  if [ "$_ubl_had" = "1" ]; then LC_ALL="$_ubl_old"; else unset LC_ALL; fi
}

_verify_sock_security() {
  [ ! -L "$1" ] && [ -d "$1" ] && [ ! -L "$2" ] && [ -S "$2" ] || return 1
  _ls_out=$(LC_ALL=C ls -ldn -- "$1" "$2" 2>/dev/null) || return 1
  _dir_ok=0
  _sock_ok=0
  _lines=0
  _old_ifs="$IFS"
  set -f
  IFS="$_nl"
  for _line in $_ls_out; do
    _lines=$((_lines + 1))
    IFS=' 	'
    set -- $_line
    _m="${1:-}"
    _u="${3:-}"
    case "$_m" in
      drwx------|drwx------@|drwx------.)
        if [ "$_u" = "$_uid" ]; then _dir_ok=$((_dir_ok + 1)); fi
        ;;
      srw-------|srw-------@|srw-------.|srwx------|srwx------@|srwx------.)
        if [ "$_u" = "$_uid" ]; then _sock_ok=$((_sock_ok + 1)); fi
        ;;
      *)
        IFS="$_old_ifs"
        set +f
        return 1
        ;;
    esac
    IFS="$_nl"
  done
  IFS="$_old_ifs"
  set +f
  [ "$_lines" -eq 2 ] && [ "$_dir_ok" -eq 1 ] && [ "$_sock_ok" -eq 1 ]
}

_can_spawn_in_dir() {
  [ ! -L "$1" ] || return 1
  if [ ! -e "$1" ]; then return 0; fi
  [ -d "$1" ] || return 1
  _sd_ls=$(LC_ALL=C ls -ldn -- "$1" 2>/dev/null) || return 1
  _sd_old_ifs="$IFS"
  set -f
  IFS=' 	'
  set -- $_sd_ls
  set +f
  IFS="$_sd_old_ifs"
  [ "${3:-}" = "$_uid" ]
}

_detect_fail_host() {
  _fh="${1:-${OMAGY_HOST:-}}"
  if [ -z "$_fh" ]; then
    if [ -n "${CLAUDECODE:-}${CLAUDE_CODE_ENTRYPOINT:-}${CLAUDE_PLUGIN_ROOT:-}${CLAUDE_PROJECT_DIR:-}" ]; then
      _fh="claude"
    elif [ -n "${CODEX_HOME:-}${CODEX_CI:-}${CODEX_THREAD_ID:-}${CODEX_SANDBOX:-}${CODEX_DESKTOP:-}${CODEX_APP_DESKTOP:-}${CODEX_CLIENT:-}${CODEX_APP_TOOLS_PIPE_PATH:-}${CODEX_APP_RUNTIME_CLI_PATH:-}${CODEX_ELECTRON_RESOURCES_PATH:-}${CODEX_MCP_NODE_PATH:-}" ]; then
      _fh="codex"
    else
      case "${__CFBundleIdentifier:-}" in
        *anthropic*|*claude*|*Claude*) _fh="claude" ;;
        *openai*|*codex*|*Codex*) _fh="codex" ;;
      esac
    fi
  fi
}

_invoke_daemon_curl() {
  set -- -H "X-Omagy-Event: $_ev" -H "X-Omagy-Cwd: $_cwd" -H "X-Omagy-Caller-Pid: $$"
  [ -n "$_host_arg" ] && set -- "$@" -H "X-Omagy-Host-Arg: $_host_arg"
  [ -n "$_guard_scope" ] && set -- "$@" -H "X-Omagy-Guard-Scope: $_guard_scope"
  [ -n "${HOME:-}" ] && set -- "$@" -H "X-Omagy-Env-HOME: $HOME"
  if [ -n "${OMAGY_HOST:-}${OMAGY_BUNDLE_DIR:-}${PLUGIN_ROOT:-}${PLUGIN_DATA:-}" ]; then
    [ -n "${OMAGY_HOST:-}" ] && set -- "$@" -H "X-Omagy-Env-OMAGY_HOST: $OMAGY_HOST"
    [ -n "${OMAGY_BUNDLE_DIR:-}" ] && set -- "$@" -H "X-Omagy-Env-OMAGY_BUNDLE_DIR: $OMAGY_BUNDLE_DIR"
    [ -n "${PLUGIN_ROOT:-}" ] && set -- "$@" -H "X-Omagy-Env-PLUGIN_ROOT: $PLUGIN_ROOT"
    [ -n "${PLUGIN_DATA:-}" ] && set -- "$@" -H "X-Omagy-Env-PLUGIN_DATA: $PLUGIN_DATA"
  fi
  if [ -n "${CLAUDECODE:-}${CLAUDE_CODE_ENTRYPOINT:-}${CLAUDE_PLUGIN_ROOT:-}${CLAUDE_PROJECT_DIR:-}${CLAUDE_CONFIG_DIR:-}" ]; then
    [ -n "${CLAUDECODE:-}" ] && set -- "$@" -H "X-Omagy-Env-CLAUDECODE: $CLAUDECODE"
    [ -n "${CLAUDE_CODE_ENTRYPOINT:-}" ] && set -- "$@" -H "X-Omagy-Env-CLAUDE_CODE_ENTRYPOINT: $CLAUDE_CODE_ENTRYPOINT"
    [ -n "${CLAUDE_PLUGIN_ROOT:-}" ] && set -- "$@" -H "X-Omagy-Env-CLAUDE_PLUGIN_ROOT: $CLAUDE_PLUGIN_ROOT"
    [ -n "${CLAUDE_PROJECT_DIR:-}" ] && set -- "$@" -H "X-Omagy-Env-CLAUDE_PROJECT_DIR: $CLAUDE_PROJECT_DIR"
    [ -n "${CLAUDE_CONFIG_DIR:-}" ] && set -- "$@" -H "X-Omagy-Env-CLAUDE_CONFIG_DIR: $CLAUDE_CONFIG_DIR"
  fi
  if [ -n "${CODEX_HOME:-}${CODEX_CI:-}${CODEX_THREAD_ID:-}${CODEX_SANDBOX:-}${CODEX_DESKTOP:-}${CODEX_APP_DESKTOP:-}${CODEX_CLIENT:-}${CODEX_APP_TOOLS_PIPE_PATH:-}${CODEX_APP_RUNTIME_CLI_PATH:-}${CODEX_ELECTRON_RESOURCES_PATH:-}${CODEX_MCP_NODE_PATH:-}" ]; then
    [ -n "${CODEX_HOME:-}" ] && set -- "$@" -H "X-Omagy-Env-CODEX_HOME: $CODEX_HOME"
    [ -n "${CODEX_CI:-}" ] && set -- "$@" -H "X-Omagy-Env-CODEX_CI: $CODEX_CI"
    [ -n "${CODEX_THREAD_ID:-}" ] && set -- "$@" -H "X-Omagy-Env-CODEX_THREAD_ID: $CODEX_THREAD_ID"
    [ -n "${CODEX_SANDBOX:-}" ] && set -- "$@" -H "X-Omagy-Env-CODEX_SANDBOX: $CODEX_SANDBOX"
    [ -n "${CODEX_DESKTOP:-}" ] && set -- "$@" -H "X-Omagy-Env-CODEX_DESKTOP: $CODEX_DESKTOP"
    [ -n "${CODEX_APP_DESKTOP:-}" ] && set -- "$@" -H "X-Omagy-Env-CODEX_APP_DESKTOP: $CODEX_APP_DESKTOP"
    [ -n "${CODEX_CLIENT:-}" ] && set -- "$@" -H "X-Omagy-Env-CODEX_CLIENT: $CODEX_CLIENT"
    [ -n "${CODEX_APP_TOOLS_PIPE_PATH:-}" ] && set -- "$@" -H "X-Omagy-Env-CODEX_APP_TOOLS_PIPE_PATH: $CODEX_APP_TOOLS_PIPE_PATH"
    [ -n "${CODEX_APP_RUNTIME_CLI_PATH:-}" ] && set -- "$@" -H "X-Omagy-Env-CODEX_APP_RUNTIME_CLI_PATH: $CODEX_APP_RUNTIME_CLI_PATH"
    [ -n "${CODEX_ELECTRON_RESOURCES_PATH:-}" ] && set -- "$@" -H "X-Omagy-Env-CODEX_ELECTRON_RESOURCES_PATH: $CODEX_ELECTRON_RESOURCES_PATH"
    [ -n "${CODEX_MCP_NODE_PATH:-}" ] && set -- "$@" -H "X-Omagy-Env-CODEX_MCP_NODE_PATH: $CODEX_MCP_NODE_PATH"
  fi
  if [ -n "${__CFBundleIdentifier:-}${CI:-}${GITHUB_ACTIONS:-}${VSCODE_PID:-}${VSCODE_IPC_HOOK_CLI:-}${CURSOR_TRACE_ID:-}${CURSOR_AGENT:-}${JETBRAINS_IDE:-}${IDEA_INITIAL_DIRECTORY:-}${TERM_PROGRAM:-}" ]; then
    [ -n "${__CFBundleIdentifier:-}" ] && set -- "$@" -H "X-Omagy-Env-__CFBundleIdentifier: $__CFBundleIdentifier"
    [ -n "${CI:-}" ] && set -- "$@" -H "X-Omagy-Env-CI: $CI"
    [ -n "${GITHUB_ACTIONS:-}" ] && set -- "$@" -H "X-Omagy-Env-GITHUB_ACTIONS: $GITHUB_ACTIONS"
    [ -n "${VSCODE_PID:-}" ] && set -- "$@" -H "X-Omagy-Env-VSCODE_PID: $VSCODE_PID"
    [ -n "${VSCODE_IPC_HOOK_CLI:-}" ] && set -- "$@" -H "X-Omagy-Env-VSCODE_IPC_HOOK_CLI: $VSCODE_IPC_HOOK_CLI"
    [ -n "${CURSOR_TRACE_ID:-}" ] && set -- "$@" -H "X-Omagy-Env-CURSOR_TRACE_ID: $CURSOR_TRACE_ID"
    [ -n "${CURSOR_AGENT:-}" ] && set -- "$@" -H "X-Omagy-Env-CURSOR_AGENT: $CURSOR_AGENT"
    [ -n "${JETBRAINS_IDE:-}" ] && set -- "$@" -H "X-Omagy-Env-JETBRAINS_IDE: $JETBRAINS_IDE"
    [ -n "${IDEA_INITIAL_DIRECTORY:-}" ] && set -- "$@" -H "X-Omagy-Env-IDEA_INITIAL_DIRECTORY: $IDEA_INITIAL_DIRECTORY"
    [ -n "${TERM_PROGRAM:-}" ] && set -- "$@" -H "X-Omagy-Env-TERM_PROGRAM: $TERM_PROGRAM"
  fi
  curl -q --noproxy '*' -s -f --connect-timeout 0.5 --max-time "$_max_time" --unix-socket "$_sock" -X POST -H "Expect:" "$@" -T - "http://localhost/hook"
}

if [ "$_use_daemon" -eq 1 ]; then
  _nl='
'
  _tab='	'
  _uid=""
  if [ -n "${EUID:-}" ]; then
    if ! command unset EUID 2>/dev/null; then
      _uid="$EUID"
    fi
  fi
  [ -z "$_uid" ] && _uid=$(id -u 2>/dev/null)
  case "$_uid" in
    ""|*[!0-9]*) _use_daemon=0 ;;
  esac
fi

if [ "$_use_daemon" -eq 1 ]; then
  if [ -n "${PWD:-}" ]; then _cwd="$PWD"; else _cwd=$(pwd 2>/dev/null); fi
  if [ -n "${OMAGY_RUNTIME_DIR:-}" ]; then
    _rt_dir="${OMAGY_RUNTIME_DIR%/}"
    [ -n "$_rt_dir" ] || _rt_dir="/"
    case "$_rt_dir" in
      /*) ;;
      *) _rt_dir="${_cwd%/}/$_rt_dir" ;;
    esac
    _rt_explicit=1
  elif [ -n "${XDG_RUNTIME_DIR:-}" ]; then
    _rt_dir="${XDG_RUNTIME_DIR%/}/oh-my-agy"
    _rt_explicit=0
  else
    _tmp="${TMPDIR:-/tmp}"
    _tmp="${_tmp%/}"
    [ -n "$_tmp" ] || _tmp="/tmp"
    _rt_dir="$_tmp/oh-my-agy-$_uid"
    _rt_explicit=0
  fi

  _key=""
  if ! _cksum_key "$DIR" "$_rt_dir" "${HOME:-}" "${PLUGIN_DATA:-}"; then
    _use_daemon=0
  else
    _sock_dir="$_rt_dir"
    _sock="$_sock_dir/hd-$_key.sock"
    _utf8_byte_len "$_sock"
    if [ "$_ubl_n" -ge 96 ]; then
      if [ "$_rt_explicit" -eq 1 ]; then
        _use_daemon=0
      else
        _sock_dir="/tmp/omagy-$_uid"
        _sock="$_sock_dir/hd-$_key.sock"
        _utf8_byte_len "$_sock"
        if [ "$_ubl_n" -ge 96 ]; then
          _use_daemon=0
        fi
      fi
    fi
  fi
fi

if [ "$_use_daemon" -eq 1 ]; then
  case "$_sock" in
    *"$_nl"*|*[[:cntrl:]]*) _use_daemon=0 ;;
  esac
fi

if [ "$_use_daemon" -eq 1 ]; then
  for _v in \
    "$_cwd" \
    "${HOME:-}" "${OMAGY_HOST:-}" "${OMAGY_BUNDLE_DIR:-}" "${PLUGIN_ROOT:-}" "${PLUGIN_DATA:-}" \
    "${CLAUDECODE:-}" "${CLAUDE_CODE_ENTRYPOINT:-}" "${CLAUDE_PLUGIN_ROOT:-}" "${CLAUDE_PROJECT_DIR:-}" "${CLAUDE_CONFIG_DIR:-}" \
    "${CODEX_HOME:-}" "${CODEX_CI:-}" "${CODEX_THREAD_ID:-}" "${CODEX_SANDBOX:-}" "${CODEX_DESKTOP:-}" "${CODEX_APP_DESKTOP:-}" \
    "${CODEX_CLIENT:-}" "${CODEX_APP_TOOLS_PIPE_PATH:-}" "${CODEX_APP_RUNTIME_CLI_PATH:-}" "${CODEX_ELECTRON_RESOURCES_PATH:-}" \
    "${CODEX_MCP_NODE_PATH:-}" "${__CFBundleIdentifier:-}" "${CI:-}" "${GITHUB_ACTIONS:-}" \
    "${VSCODE_PID:-}" "${VSCODE_IPC_HOOK_CLI:-}" "${CURSOR_TRACE_ID:-}" "${CURSOR_AGENT:-}" \
    "${JETBRAINS_IDE:-}" "${IDEA_INITIAL_DIRECTORY:-}" "${TERM_PROGRAM:-}"; do
    [ -z "$_v" ] && continue
    case "$_v" in
      *"$_nl"*|*[[:cntrl:]]*|" "*|*" "|"$_tab"*|*"$_tab") _use_daemon=0; break ;;
    esac
  done
fi

if [ "$_use_daemon" -eq 1 ]; then
  case "$_ev" in
    pre-tool-use) _max_time=3 ;;
    stop) _max_time=12 ;;
    *) _max_time=8 ;;
  esac
  if _verify_sock_security "$_sock_dir" "$_sock"; then
    _curl_rc=0
    _invoke_daemon_curl || _curl_rc=$?
    if [ "$_curl_rc" -eq 0 ]; then
      exit 0
    elif [ "$_curl_rc" -eq 7 ]; then
      _spawn_daemon=1
    elif [ "$_curl_rc" -eq 2 ]; then
      _spawn_daemon=0
    else
      printf '[oh-my-agy] hook daemon fallback (%s rc=%s)\n' "$_ev" "$_curl_rc" >&2
      _detect_fail_host "$_host_arg"
      if [ "$_ev" = "stop" ] && [ "$_fh" != "claude" ] && [ "$_fh" != "codex" ]; then
        echo '{"decision":"stop"}'
      elif [ "$_ev" = "pre-tool-use" ] && [ "$_fh" != "claude" ] && [ "$_fh" != "codex" ]; then
        echo '{"decision":"ask"}'
      else
        echo '{}'
      fi
      exit 0
    fi
  elif _can_spawn_in_dir "$_sock_dir" && [ ! -e "$_sock" ] && [ ! -L "$_sock" ]; then
    _spawn_daemon=1
  fi
fi

node_ge_18() {
  [ -n "${1:-}" ] && [ -x "$1" ] || return 1
  case "$("$1" -v 2>/dev/null)" in
    v1[89].*|v[2-9][0-9].*|v[1-9][0-9][0-9].*) return 0 ;;
    *) return 1 ;;
  esac
}
NODE=""
if [ -n "${OMAGY_NODE:-}" ]; then
  _cand="$OMAGY_NODE"
  if [ ! -x "$_cand" ]; then _cand=$(command -v "$OMAGY_NODE" 2>/dev/null || true); fi
  if node_ge_18 "$_cand"; then NODE="$_cand"; fi
else
  if [ "${OMAGY_SKIP_SYSTEM_NODE:-0}" != "1" ]; then
    _cand=$(command -v node 2>/dev/null || true)
    if node_ge_18 "$_cand"; then NODE="$_cand"; fi
    if [ -z "$NODE" ]; then
      for c in /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node \
        "${PROGRAMFILES:-/nonexistent}/nodejs/node.exe" \
        "${LOCALAPPDATA:-/nonexistent}/Programs/nodejs/node.exe"; do
        if node_ge_18 "$c"; then NODE="$c"; break; fi
      done
    fi
  fi
  if [ -z "$NODE" ]; then
    for c in \
      "$HOME"/.volta/bin/node \
      "$HOME"/.local/share/fnm/aliases/default/bin/node \
      "$HOME"/.fnm/aliases/default/bin/node \
      "$HOME"/.local/share/mise/shims/node \
      "$HOME"/.asdf/shims/node \
      "$HOME"/.nodenv/shims/node; do
      if node_ge_18 "$c"; then NODE="$c"; break; fi
    done
  fi
  if [ -z "$NODE" ] && [ -d "$HOME/.nvm/versions/node" ]; then
    # Pass 1: find highest numeric version >= 18 and invoke node_ge_18 once
    _best_cand=""
    _best_maj=-1
    _best_min=-1
    _best_pat=-1
    for nvm_cand in "$HOME"/.nvm/versions/node/v*/bin/node; do
      [ -x "$nvm_cand" ] || continue
      _ver="${nvm_cand%/bin/node}"
      _ver="${_ver##*/v}"
      case "$_ver" in
        *.*.*) _maj="${_ver%%.*}"; _rest="${_ver#*.}"; _min="${_rest%%.*}"; _pat="${_rest#*.}" ;;
        *.*) _maj="${_ver%%.*}"; _min="${_ver#*.}"; _pat=0 ;;
        *) continue ;;
      esac
      _pat="${_pat%%[!0-9]*}"
      case "$_maj:$_min:$_pat" in
        *[!0-9:]*|*::*|:*|*:) continue ;;
      esac
      [ "$_maj" -ge 18 ] 2>/dev/null || continue
      if [ "$_maj" -gt "$_best_maj" ] \
        || { [ "$_maj" -eq "$_best_maj" ] && [ "$_min" -gt "$_best_min" ]; } \
        || { [ "$_maj" -eq "$_best_maj" ] && [ "$_min" -eq "$_best_min" ] && [ "$_pat" -gt "$_best_pat" ]; }; then
        _best_cand="$nvm_cand"
        _best_maj="$_maj"
        _best_min="$_min"
        _best_pat="$_pat"
      fi
    done
    if [ -n "$_best_cand" ] && node_ge_18 "$_best_cand"; then
      NODE="$_best_cand"
    elif [ -n "$_best_cand" ]; then
      # Pass 2: highest candidate failed; find highest working remaining candidate
      _bad_cand="$_best_cand"
      _best_maj=-1
      _best_min=-1
      _best_pat=-1
      for nvm_cand in "$HOME"/.nvm/versions/node/v*/bin/node; do
        [ "$nvm_cand" = "$_bad_cand" ] && continue
        [ -x "$nvm_cand" ] || continue
        _ver="${nvm_cand%/bin/node}"
        _ver="${_ver##*/v}"
        case "$_ver" in
          *.*.*) _maj="${_ver%%.*}"; _rest="${_ver#*.}"; _min="${_rest%%.*}"; _pat="${_rest#*.}" ;;
          *.*) _maj="${_ver%%.*}"; _min="${_ver#*.}"; _pat=0 ;;
          *) continue ;;
        esac
        _pat="${_pat%%[!0-9]*}"
        case "$_maj:$_min:$_pat" in
          *[!0-9:]*|*::*|:*|*:) continue ;;
        esac
        [ "$_maj" -ge 18 ] 2>/dev/null || continue
        if [ "$_maj" -gt "$_best_maj" ] \
          || { [ "$_maj" -eq "$_best_maj" ] && [ "$_min" -gt "$_best_min" ]; } \
          || { [ "$_maj" -eq "$_best_maj" ] && [ "$_min" -eq "$_best_min" ] && [ "$_pat" -gt "$_best_pat" ]; }; then
          if node_ge_18 "$nvm_cand"; then
            NODE="$nvm_cand"
            _best_maj="$_maj"
            _best_min="$_min"
            _best_pat="$_pat"
          fi
        fi
      done
    fi
  fi
fi
if [ -z "$NODE" ]; then
  _omagy_host=""
  _prev=""
  for _a in "$@"; do
    case "$_a" in
      --host=claude|--host=codex|--host=antigravity) _omagy_host="${_a#--host=}" ;;
    esac
    if [ "$_prev" = "--host" ]; then _omagy_host="$_a"; fi
    _prev="$_a"
  done
  _detect_fail_host "$_omagy_host"
  _omagy_host="$_fh"
  case "${1:-}" in
    session-start|pre-invocation|user-prompt-submit|pre-tool-use|post-tool-use|subagent-start|subagent-stop|pre-compact|post-compact|stop|"")
      while IFS= read -r _omagy_line || [ -n "$_omagy_line" ]; do :; done
      if [ "${1:-}" = "stop" ] && [ "$_omagy_host" != "claude" ] && [ "$_omagy_host" != "codex" ]; then
        echo '{"decision":"stop"}'
      elif [ "${1:-}" = "pre-tool-use" ] && [ "$_omagy_host" != "claude" ] && [ "$_omagy_host" != "codex" ]; then
        echo '{"decision":"ask"}'
      else
        echo '{}'
      fi
      exit 0
      ;;
    *)
      echo '{"ok":false,"error":"node_not_found"}'
      exit 2
      ;;
  esac
fi
if [ "$_spawn_daemon" -eq 1 ] && [ -n "$_sock" ] && [ -n "$_rt_dir" ] && [ -f "$DIR/omagy-daemon.mjs" ]; then
  "$NODE" "$DIR/omagy-daemon.mjs" --socket "$_sock" --hooks-dir "$DIR" --runtime-dir "$_rt_dir" </dev/null >/dev/null 2>&1 &
fi
exec "$NODE" "$DIR/omagy-hook.mjs" "$@"
