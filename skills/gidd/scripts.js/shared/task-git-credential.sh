#!/bin/sh
# Git appends the credential operation after the helper's fixed arguments.
test "$4" = get || exit 0
protocol=
host=
while IFS= read -r line && test -n "$line"; do
    case "$line" in
        protocol=*) protocol=${line#protocol=} ;;
        host=*) host=${line#host=} ;;
    esac
done
test "$protocol" = https && test "$(printf '%s' "$host" | tr '[:upper:]' '[:lower:]')" = "$2" || exit 0
token=$("$1" auth token --hostname "$2" --user "$3") || exit 1
printf 'username=%s\npassword=%s\n' "$3" "$token"
