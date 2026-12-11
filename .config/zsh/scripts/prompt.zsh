# Expand only our prompt variables; branch names stay data, not shell code.
setopt prompt_subst
autoload -Uz add-zsh-hook

# Prompt configuration (change these in one place).
readonly _DUC_PROMPT_SYMBOL='❯'
readonly _DUC_PROMPT_OK_COLOR='green'
readonly _DUC_PROMPT_ERR_COLOR='red'
readonly _DUC_PROMPT_GIT_COLOR='magenta'
readonly _DUC_PROMPT_PATH_COLOR='cyan'

_duc_prompt_precmd() {
  local exit_status=$?
  local branch

  _duc_prompt_symbol="%B%F{${_DUC_PROMPT_OK_COLOR}}${_DUC_PROMPT_SYMBOL}%f%b"
  (( exit_status == 0 )) || _duc_prompt_symbol="%B%F{${_DUC_PROMPT_ERR_COLOR}}${_DUC_PROMPT_SYMBOL}%f%b"

  _duc_prompt_git=''
  branch=$(command git branch --show-current 2>/dev/null) || return 0
  if [[ -z $branch ]]; then
    branch=$(command git rev-parse --short HEAD 2>/dev/null) || return 0
  fi

  (( ${#branch} <= 35 )) || branch="${branch[1,35]}…"
  # Percent signs have special meaning during Zsh's prompt rendering.
  _duc_prompt_git=" %B%F{${_DUC_PROMPT_GIT_COLOR}} ${branch//\%/%%}%f%b"
}

add-zsh-hook precmd _duc_prompt_precmd
PROMPT="%B%F{${_DUC_PROMPT_PATH_COLOR}}%(3~|.../|)%2~%f%b\${_duc_prompt_git}"$'\n''${_duc_prompt_symbol} '
RPROMPT=''
