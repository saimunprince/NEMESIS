'use strict';
/**
 * electron-builder afterPack hook: flips Electron fuses on the packed exe (security review E-28).
 * electron-builder 25 has no `electronFuses` option, so this uses the official @electron/fuses.
 *
 *   RunAsNode off                      the signed exe can't be used as a plain Node runner
 *   NODE_OPTIONS / --inspect off       no code injection through env vars or the debugger flags
 *   OnlyLoadAppFromAsar on             the app code comes only from resources/app.asar
 *   CookieEncryption on                cookies on disk are encrypted with the OS key
 *   GrantFileProtocolExtraPrivileges off   file:// gets no extra powers (the app uses http://127.0.0.1)
 *
 * Embedded ASAR integrity is left off: it needs the integrity resource that electron-builder 25
 * does not write on Windows; turning it on without that would stop the app from starting.
 */
const path = require('path');

exports.default = async function afterPack(context) {
  const { flipFuses, FuseVersion, FuseV1Options } = require('@electron/fuses');
  const name = context.packager.appInfo.productFilename;
  const exe = context.electronPlatformName === 'darwin'
    ? path.join(context.appOutDir, `${name}.app`)
    : path.join(context.appOutDir, context.electronPlatformName === 'win32' ? `${name}.exe` : name);
  await flipFuses(exe, {
    version: FuseVersion.V1,
    resetAdHocDarwinSignature: context.electronPlatformName === 'darwin',
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
    [FuseV1Options.EnableCookieEncryption]: true,
    [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
  });
  console.log(`  • fuses flipped on ${path.basename(exe)}`);
};
