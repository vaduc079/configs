#!/bin/zsh
export ZDOTDIR=$HOME/.config/zsh
export PI_CACHE_RETENTION=long

# history
HISTFILE=~/.config/zsh/.histfile
HISTSIZE=1000
SAVEHIST=1000
setopt HIST_FIND_NO_DUPS
setopt HIST_IGNORE_ALL_DUPS
setopt HIST_IGNORE_SPACE
setopt INC_APPEND_HISTORY

bindkey -v

# completion
zstyle ':completion:*' menu select

source_if_exists() {
  [[ -r "$1" && -f "$1" ]] && source "$1"
}

source_dir() {
  local dir=$1 file
  [[ -d $dir ]] || return 0
  for file in "$dir"/*(DN-.); do
    case ${file:t} in
      .gitkeep|.DS_Store) continue ;;
    esac
    [[ -r $file ]] && source "$file"
  done
}

# load local env
source_if_exists $ZDOTDIR/.shenv

# set aliases
source $HOME/.aliases
source_dir $ZDOTDIR/aliases

# load keybindings
source $ZDOTDIR/.keybindings

# generated scripts are cached here and regenerated when the tool's binary is newer
ZSH_CACHE_DIR=${XDG_CACHE_HOME:-$HOME/.cache}/zsh

# usage: _cached_init starship init zsh
_cached_init() {
  local cache=$ZSH_CACHE_DIR/$1.zsh bin=${commands[$1]}
  [[ -n $bin ]] || return
  [[ -s $cache && $cache -nt $bin ]] || { mkdir -p ${cache:h}; "$@" >| $cache }
  source $cache
}

# rex completion on fpath, must come before compinit
if (( $+commands[rex] )); then
  [[ -s $ZSH_CACHE_DIR/completions/_rex && $ZSH_CACHE_DIR/completions/_rex -nt $commands[rex] ]] ||
    { mkdir -p $ZSH_CACHE_DIR/completions; rex completion zsh >| $ZSH_CACHE_DIR/completions/_rex }
  fpath=($ZSH_CACHE_DIR/completions $fpath)
fi

# load plugins
source $ZDOTDIR/.plugins

# The next line enables shell command completion for gcloud.
if [ -f "$HOME/projects/apps/google-cloud-sdk/completion.zsh.inc" ]; then . "$HOME/projects/apps/google-cloud-sdk/completion.zsh.inc"; fi

# autocomplete
autoload -U +X bashcompinit && bashcompinit
# complete -o nospace -C /usr/bin/terraform terraform
complete -C '/usr/local/bin/aws_completer' aws

##################
# custom scripts #
##################
source_dir $ZDOTDIR/functions

# let gpg know where to read input from
[[ -n $TTY ]] && export GPG_TTY=$TTY

# starship prompt
# eval "$(starship init zsh)"

# native zsh prompt
source $ZDOTDIR/scripts/prompt.zsh

_cached_init zoxide init zsh

eval "$(/opt/homebrew/bin/mise activate zsh)"

# bun completions
[ -s "$HOME/.bun/_bun" ] && source "$HOME/.bun/_bun"
