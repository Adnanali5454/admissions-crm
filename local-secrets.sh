# Sourced by run-local.sh, verify-local.sh and install-mac.sh.
#
# Sets SESSION_SECRET (signs sign-ins) and CREDENTIALS_KEY (encrypts saved integration
# credentials). Values already in the environment win. Otherwise random ones are created
# once and kept in .local-secrets next to this file, which git ignores.
_secrets_file="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/.local-secrets"
_session=${SESSION_SECRET:-}
_credentials=${CREDENTIALS_KEY:-}
if [ ! -f "$_secrets_file" ]; then
  ( umask 077
    printf 'SESSION_SECRET=%s\nCREDENTIALS_KEY=%s\n' \
      "${_session:-$(openssl rand -hex 32)}" "${_credentials:-$(openssl rand -hex 32)}" > "$_secrets_file" )
fi
. "$_secrets_file"
export SESSION_SECRET=${_session:-$SESSION_SECRET} CREDENTIALS_KEY=${_credentials:-$CREDENTIALS_KEY}
unset _secrets_file _session _credentials
