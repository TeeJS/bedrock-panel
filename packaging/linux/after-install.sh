#!/bin/bash

if type update-alternatives >/dev/null 2>&1; then
    # Remove previous link if it doesn't use update-alternatives
    if [ -L '/usr/bin/${executable}' -a -e '/usr/bin/${executable}' -a "`readlink '/usr/bin/${executable}'`" != '/etc/alternatives/${executable}' ]; then
        rm -f '/usr/bin/${executable}'
    fi
    update-alternatives --install '/usr/bin/${executable}' '${executable}' '/opt/${sanitizedProductName}/${executable}' 100 || ln -sf '/opt/${sanitizedProductName}/${executable}' '/usr/bin/${executable}'
else
    ln -sf '/opt/${sanitizedProductName}/${executable}' '/usr/bin/${executable}'
fi

# Check if user namespaces are supported by the kernel and working with a quick test:
if ! { [[ -L /proc/self/ns/user ]] && unshare --user true; }; then
    # Use SUID chrome-sandbox only on systems without user namespaces:
    chmod 4755 '/opt/${sanitizedProductName}/chrome-sandbox' || true
else
    chmod 0755 '/opt/${sanitizedProductName}/chrome-sandbox' || true
fi

if hash update-mime-database 2>/dev/null; then
    update-mime-database /usr/share/mime || true
fi

if hash update-desktop-database 2>/dev/null; then
    update-desktop-database /usr/share/applications || true
fi

# Install apparmor profile. (Ubuntu 24+)
# First check if the version of AppArmor running on the device supports our profile.
# This is in order to keep backwards compatibility with Ubuntu 22.04 which does not support abi/4.0.
# In that case, we just skip installing the profile since the app runs fine without it on 22.04.
#
# Those apparmor_parser flags are akin to performing a dry run of loading a profile.
# https://wiki.debian.org/AppArmor/HowToUse#Dumping_profiles
#
# Unfortunately, at the moment AppArmor doesn't have a good story for backwards compatibility.
# https://askubuntu.com/questions/1517272/writing-a-backwards-compatible-apparmor-profile
if apparmor_status --enabled > /dev/null 2>&1; then
  APPARMOR_PROFILE_SOURCE='/opt/${sanitizedProductName}/resources/apparmor-profile'
  APPARMOR_PROFILE_TARGET='/etc/apparmor.d/${executable}'
  if apparmor_parser --skip-kernel-load --debug "$APPARMOR_PROFILE_SOURCE" > /dev/null 2>&1; then
    cp -f "$APPARMOR_PROFILE_SOURCE" "$APPARMOR_PROFILE_TARGET"

    # Updating the current AppArmor profile is not possible and probably not meaningful in a chroot'ed environment.
    # Use cases are for example environments where images for clients are maintained.
    # There, AppArmor might correctly be installed, but live updating makes no sense.
    if ! { [ -x '/usr/bin/ischroot' ] && /usr/bin/ischroot; } && hash apparmor_parser 2>/dev/null; then
      # Extra flags taken from dh_apparmor:
      # > By using '-W -T' we ensure that any abstraction updates are also pulled in.
      # https://wiki.debian.org/AppArmor/Contribute/FirstTimeProfileImport
      apparmor_parser --replace --write-cache --skip-read-cache "$APPARMOR_PROFILE_TARGET"
    fi
  else
    echo "Skipping the installation of the AppArmor profile as this version of AppArmor does not seem to support the bundled profile"
  fi
fi

# ---- Bedrock Panel: device access -------------------------------------------------------------
# Everything above this line is electron-builder's stock postinst. `deb.afterInstall` REPLACES that
# script rather than appending to it, so the stock body is reproduced here on purpose — dropping it
# would cost the /usr/bin symlink, the chrome-sandbox mode fix, and the AppArmor profile.
#
# Linux keeps raw HID devices and /dev/uinput root-only, so the app can see the DK-QUAKE / ARIS-68
# console on the USB bus but never open it. apt already runs this as root, so installing the package
# is the whole setup: nothing is asked of the person installing it. A source checkout or an AppImage
# has no installer, and the app tells those two what to do instead (Settings -> Hardware ->
# Device access).
RULE_SRC='/opt/${sanitizedProductName}/70-bedrock-panel.rules'
RULE_DST='/usr/lib/udev/rules.d/70-bedrock-panel.rules'

if [ -f "$RULE_SRC" ]; then
    install -Dm644 "$RULE_SRC" "$RULE_DST"
    # Best effort: a container or a chroot has no running udevd, and that must never fail the install.
    udevadm control --reload-rules >/dev/null 2>&1 || true
    # --action=add, not the default "change": logind applies a uaccess ACL when a device is ADDED to
    # a seat, and /dev/uinput is a static node that was created long before this rule existed.
    udevadm trigger --action=add --subsystem-match=hidraw --subsystem-match=misc >/dev/null 2>&1 || true
fi

# ---- Bedrock Panel: "Fix typing access" helper -------------------------------------------------------
# The app's button runs this through pkexec after an administrator password. It lives outside /opt (whose
# directory is group-writable and has a space in its name) so that every directory above it is root-only
# writable, which the helper itself checks before it does anything. Install it with fixed owner and mode.
HELPER_SRC='/opt/${sanitizedProductName}/grant-uinput.sh'
HELPER_DIR='/usr/libexec/bedrock-panel'
POLICY_SRC='/opt/${sanitizedProductName}/com.bedrockpanel.grant-uinput.policy'
POLICY_DST='/usr/share/polkit-1/actions/com.bedrockpanel.grant-uinput.policy'

if [ -f "$HELPER_SRC" ] && [ -f "$POLICY_SRC" ]; then
    install -d -m 0755 -o root -g root "$HELPER_DIR"
    install -m 0755 -o root -g root "$HELPER_SRC" "$HELPER_DIR/grant-uinput"
    install -D -m 0644 -o root -g root "$POLICY_SRC" "$POLICY_DST"
fi

