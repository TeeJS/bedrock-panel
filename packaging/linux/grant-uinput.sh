#!/bin/bash
# Bedrock Panel: re-apply the udev rule's device access for /dev/uinput.
#
# Run only through pkexec (see com.bedrockpanel.grant-uinput.policy), after the person has typed an
# administrator password. Installed by the .deb to /usr/libexec/bedrock-panel/grant-uinput, root:root 0755.
#
# The one privileged step is `udevadm trigger --action=add` for /dev/uinput: the same call the package's
# postinst makes. Access stays session-managed (uaccess): logind gives it to the active seat user and takes
# it away at logout. No ACL is set by hand, no group is changed, nothing persists for the account.
#
# Takes no arguments. Reads nothing from the caller but PKEXEC_UID, and only to confirm that a real,
# non-root user asked. The lines tagged @sub are the only ones the tests rewrite (fake paths, no root).
#
# Exit codes: 0 done; 10 this file or a parent directory is not root-owned and root-only writable;
#             11 PKEXEC_UID missing or not a real non-root user; 12 an argument was given;
#             13 the trigger or settle failed.
set -u
PATH=/usr/bin:/bin                                   # @sub
SELF_EXPECTED=/usr/libexec/bedrock-panel/grant-uinput  # @sub
ROOT_UID=0                                           # @sub
STAT=/usr/bin/stat                                   # @sub
GETENT=/usr/bin/getent                               # @sub
READLINK=/usr/bin/readlink                           # @sub
UDEVADM=/usr/bin/udevadm                             # @sub

[ "$#" -eq 0 ] || exit 12

uid="${PKEXEC_UID-}"
case "$uid" in ''|*[!0-9]*) exit 11 ;; esac
[ "$uid" -ne "$ROOT_UID" ] || exit 11
"$GETENT" passwd "$uid" >/dev/null 2>&1 || exit 11

# The file that is running must be the installed one, not a copy or a symlink to something else.
[ "$("$READLINK" -f -- "$0")" = "$SELF_EXPECTED" ] || exit 10

# Every link of the chain, from the file up to /: owned by root, no write bit for group or other,
# not a symlink. A directory someone else can write to would let them swap this file.
p="$SELF_EXPECTED"
while :; do
  [ ! -L "$p" ] || exit 10
  read -r owner mode < <("$STAT" -c '%u %a' -- "$p") || exit 10
  [ "$owner" -eq "$ROOT_UID" ] || exit 10
  [ $(( 8#$mode & 8#022 )) -eq 0 ] || exit 10
  [ "$p" != / ] || break
  p="$(dirname -- "$p")"
done

"$UDEVADM" trigger --action=add --subsystem-match=misc --sysname-match=uinput || exit 13
"$UDEVADM" settle --timeout=5 || exit 13
exit 0
