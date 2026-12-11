#!/bin/bash

# Delete the link to the binary
# update-alternatives --remove <name> <path>: 'path' must be the registered alternative binary,
# not the generic symlink — see https://man7.org/linux/man-pages/man1/update-alternatives.1.html
if type update-alternatives >/dev/null 2>&1; then
    update-alternatives --remove '${executable}' '/opt/${sanitizedProductName}/${executable}'
else
    rm -f '/usr/bin/${executable}'
fi

APPARMOR_PROFILE_DEST='/etc/apparmor.d/${executable}'

# Remove and unload apparmor profile.
if [ -f "$APPARMOR_PROFILE_DEST" ]; then
  # Unload the profile from the running kernel before deleting the file so the
  # policy is not left enforced until the next reboot.  Mirror the chroot guard
  # used in the after-install script — live AppArmor operations are not
  # meaningful inside a chroot.
  # https://wiki.debian.org/AppArmor/HowToUse
  if apparmor_status --enabled > /dev/null 2>&1; then
    if ! { [ -x '/usr/bin/ischroot' ] && /usr/bin/ischroot; } && hash apparmor_parser 2>/dev/null; then
      apparmor_parser --remove "$APPARMOR_PROFILE_DEST" || true
    fi
  fi
  rm -f "$APPARMOR_PROFILE_DEST"
fi
# ---- Bedrock Panel: device access -------------------------------------------------------------
# Stock postrm above (afterRemove replaces it, same as afterInstall). Take the udev rule back out so
# removing the package leaves no device permissions behind.
RULE_DST='/usr/lib/udev/rules.d/70-bedrock-panel.rules'

if [ -f "$RULE_DST" ]; then
    rm -f "$RULE_DST"
    udevadm control --reload-rules >/dev/null 2>&1 || true
fi

# The "Fix typing access" helper and its polkit action go with the package.
rm -f '/usr/libexec/bedrock-panel/grant-uinput' '/usr/share/polkit-1/actions/com.bedrockpanel.grant-uinput.policy'
rmdir '/usr/libexec/bedrock-panel' 2>/dev/null || true

