#!/usr/bin/env python3
"""Release metadata and asset checks for the NSH app.

  release.py version [--root DIR]
      Prints nsh.json's version after checking every versioned file agrees.
  release.py bump VERSION [--root DIR]
      Sets VERSION in nsh.json (and raises its build), core/Cargo.toml, the
      two Cargo.lock files and the plugin's manifest.json.
  release.py checksums DIR
      Writes DIR/SHA256SUMS over the release assets.
  release.py verify DIR --version VERSION [--skip-mobile PLATFORM]... [--root DIR]
      Checks DIR holds exactly the release's assets: the desktop archives
      `nsh package` makes, the signed update manifest (whose archive URLs
      name this version's release), the iOS and Android packages, the
      installers and SHA256SUMS, each matching the others. `--skip-mobile`
      leaves one mobile package out (a local check of a partial set); the
      release workflow never passes it.

`verify` checks the manifest's signature against nsh.json's
`updater.publicKey` with the `cryptography` package; it is what the app does
before it trusts an update. The updater is desktop only: the manifest must
name exactly the desktop platforms, never the mobile packages.
"""
import argparse
import base64
import hashlib
import io
import json
import pathlib
import plistlib
import re
import struct
import sys
import tarfile
import zipfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
APP_ID = "dev.huacnlee.omamail"
NAME = "Omamail"
REPOSITORY = "huacnlee/omamail"
VERSION = re.compile(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)")
# NSH updater platforms, as `nsh update-manifest` names them, and the
# archive each comes from.
PLATFORMS = {
    "macos-aarch64": "tar.gz",
    "linux-x86_64": "tar.gz",
    "linux-aarch64": "tar.gz",
    "windows-x86_64": "zip",
}
# Mobile packages, published beside the archives but never in the update
# manifest: `nsh package --target ios` (an .ipa, signed or not) and
# `--target android --abi arm64-v8a` (an .apk, release- or debug-signed).
MOBILE = {
    "ios-arm64": "ipa",
    "android-arm64": "apk",
}
INSTALLERS = ("install.sh", "install.ps1")
# nsh-updater's signature framing (crates/nsh-updater/src/lib.rs, CONTEXT).
SIGNATURE_CONTEXT = b"nsh-updater-manifest\0"
MAX_MANIFEST = 1024 * 1024


class ReleaseError(Exception):
    pass


def fail(message):
    raise ReleaseError(message)


def archives(version):
    # Release file names are lower case; the app keeps its display name.
    return {f"{NAME.lower()}-{version}-{platform}.{ext}": platform for platform, ext in PLATFORMS.items()}


def mobile_packages(version, skip=()):
    return {f"{NAME.lower()}-{version}-{platform}.{ext}": platform
            for platform, ext in MOBILE.items() if platform not in skip}


def release_assets(version, skip_mobile=()):
    return sorted([*archives(version), *mobile_packages(version, skip_mobile),
                   "latest.json", "latest.json.sig", *INSTALLERS, "SHA256SUMS"])


# Versioned files: (path, pattern whose group 2 is the version).
def versioned(root):
    return [
        (root / "core/Cargo.toml", re.compile(r'(\A\[package\]\nname = "omamail"\nversion = ")([^"]+)(")')),
        (root / "core/Cargo.lock", re.compile(r'(^\[\[package\]\]\nname = "omamail"\nversion = ")([^"]+)(")', re.M)),
        (root / "ext/omamail-native/Cargo.lock",
         re.compile(r'(^\[\[package\]\]\nname = "omamail"\nversion = ")([^"]+)(")', re.M)),
    ]


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def parse(version):
    if not VERSION.fullmatch(version or ""):
        fail(f"expected MAJOR.MINOR.PATCH, got {version!r}")
    return tuple(map(int, version.split(".")))


def current_version(root):
    config = read_json(root / "nsh.json")
    version = config.get("version")
    parse(version)
    if config.get("id") != APP_ID:
        fail(f"nsh.json id is {config.get('id')!r}, not {APP_ID}")
    for path, pattern in versioned(root):
        found = pattern.findall(path.read_text(encoding="utf-8"))
        if len(found) != 1:
            fail(f"expected one omamail version in {path.relative_to(root)}")
        if found[0][1] != version:
            fail(f"{path.relative_to(root)} has {found[0][1]}, nsh.json has {version}")
    return version


def bump(root, version):
    current = current_version(root)
    if parse(version) <= parse(current):
        fail(f"the new version must be newer than {current}")
    plugin = read_json(root / "manifest.json")
    if parse(version) < parse(plugin.get("version")):
        fail(f"manifest.json is already at {plugin['version']}")
    edits = {}
    nsh = (root / "nsh.json").read_text(encoding="utf-8")
    build = read_json(root / "nsh.json").get("build", 0)
    if not isinstance(build, int) or build < 0:
        fail("nsh.json build must be a whole number")
    nsh, count = re.subn(r'("version"\s*:\s*")[^"]+(")', lambda m: m[1] + version + m[2], nsh, count=1)
    if count != 1:
        fail("nsh.json has no version")
    if '"build"' in nsh:
        nsh = re.sub(r'("build"\s*:\s*)\d+', lambda m: f"{m[1]}{build + 1}", nsh, count=1)
    else:
        nsh = nsh.replace(f'"version": "{version}"', f'"version": "{version}",\n  "build": {build + 1}', 1)
    edits[root / "nsh.json"] = nsh
    manifest, count = re.subn(r'("version"\s*:\s*")[^"]+(")', lambda m: m[1] + version + m[2],
                              (root / "manifest.json").read_text(encoding="utf-8"), count=1)
    if count != 1:
        fail("manifest.json has no version")
    edits[root / "manifest.json"] = manifest
    for path, pattern in versioned(root):
        text, count = pattern.subn(lambda m: m[1] + version + m[3], path.read_text(encoding="utf-8"))
        if count != 1:
            fail(f"expected one omamail version in {path.relative_to(root)}")
        edits[path] = text
    for path, text in edits.items():
        path.write_text(text, encoding="utf-8")
    if current_version(root) != version:
        fail("bump left the versions disagreeing")
    return [str(path.relative_to(root)) for path in edits]


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def regular_files(directory):
    files = {}
    for path in sorted(directory.iterdir()):
        if path.is_symlink() or not path.is_file():
            fail(f"{path.name} is not a regular file")
        files[path.name] = path
    return files


def write_checksums(directory):
    files = regular_files(directory)
    files.pop("SHA256SUMS", None)
    lines = [f"{sha256(path)}  {name}\n" for name, path in files.items()]
    (directory / "SHA256SUMS").write_text("".join(lines), encoding="utf-8")


def read_checksums(path):
    sums = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        match = re.fullmatch(r"([0-9a-f]{64})  ([A-Za-z0-9._-]+)", line)
        if not match or match[2] in sums:
            fail(f"SHA256SUMS has an invalid or repeated line: {line!r}")
        sums[match[2]] = match[1]
    return sums


def app_json_in(archive, platform):
    """The app.json inside an archive, after checking its one top-level directory."""
    top = f"{NAME}.app" if platform.startswith("macos") else NAME
    inner = f"{top}/Contents/Resources/nsh/app.json" if platform.startswith("macos") else f"{top}/nsh/app.json"
    runner = {
        "macos-aarch64": f"{top}/Contents/MacOS/{NAME}",
        "linux-x86_64": f"{top}/{NAME}",
        "linux-aarch64": f"{top}/{NAME}",
        "windows-x86_64": f"{top}/{NAME}.exe",
    }[platform]
    if archive.name.endswith(".zip"):
        with zipfile.ZipFile(archive) as package:
            names = package.namelist()
            contents = {inner: package.read(inner)} if inner in names else {}
    else:
        with tarfile.open(archive, "r:gz") as package:
            members = {member.name.rstrip("/"): member for member in package.getmembers()}
            names = list(members)
            contents = {inner: package.extractfile(members[inner]).read()} if inner in members else {}
    for name in names:
        parts = pathlib.PurePosixPath(name).parts
        if not parts or parts[0] != top or ".." in parts or name.startswith("/") or "\\" in name:
            fail(f"{archive.name} has an entry outside {top}/: {name!r}")
    stripped = {name.rstrip("/") for name in names}
    for required in (inner, runner):
        if required not in stripped:
            fail(f"{archive.name} has no {required}")
    return json.loads(contents[inner])


def zip_names(package):
    """A mobile package's entries, after checking none leaves the archive."""
    try:
        archive = zipfile.ZipFile(package)
    except zipfile.BadZipFile:
        fail(f"{package.name} is not a zip archive")
    names = archive.namelist()
    for name in names:
        parts = pathlib.PurePosixPath(name).parts
        if not parts or ".." in parts or name.startswith("/") or "\\" in name:
            fail(f"{package.name} has an unsafe entry: {name!r}")
    return archive, set(names)


def manifest_strings(data):
    """The string pool of a compiled AndroidManifest.xml (binary XML)."""
    try:
        kind, header, _ = struct.unpack_from("<HHI", data, 0)
        if kind != 0x0003:
            fail("AndroidManifest.xml is not compiled XML")
        offset = header
        kind, header, size, count, _, flags, start, _ = struct.unpack_from("<HHIIIIII", data, offset)
        if kind != 0x0001:
            fail("AndroidManifest.xml has no string pool")
        offsets = struct.unpack_from(f"<{count}I", data, offset + header)
        strings = set()
        for item in offsets:
            at = offset + start + item
            if flags & 0x100:  # UTF-8: character count, byte count, bytes
                at += 2 if data[at] & 0x80 else 1
                length = data[at]
                if length & 0x80:
                    length = ((length & 0x7F) << 8) | data[at + 1]
                    at += 1
                at += 1
                strings.add(data[at:at + length].decode("utf-8"))
            else:  # UTF-16: unit count, then units
                (length,) = struct.unpack_from("<H", data, at)
                at += 2
                if length & 0x8000:
                    (low,) = struct.unpack_from("<H", data, at)
                    length = ((length & 0x7FFF) << 16) | low
                    at += 2
                strings.add(data[at:at + 2 * length].decode("utf-16-le"))
        return strings
    except (struct.error, IndexError, UnicodeDecodeError):
        fail("AndroidManifest.xml is malformed")


def check_mobile(package, platform, version):
    archive, names = zip_names(package)
    with archive:
        if platform.startswith("ios"):
            app = f"Payload/{NAME}.app"
            if any(not name.startswith("Payload/") for name in names):
                fail(f"{package.name} has entries outside Payload/")
            if f"{app}/Info.plist" not in names:
                fail(f"{package.name} has no {app}/Info.plist")
            try:
                info = plistlib.loads(archive.read(f"{app}/Info.plist"))
            except (plistlib.InvalidFileException, ValueError) as error:
                fail(f"{package.name}'s Info.plist is unreadable ({error})")
            executable = info.get("CFBundleExecutable")
            if not isinstance(executable, str) or "/" in executable or executable in ("", ".", ".."):
                fail(f"{package.name}'s Info.plist names no executable")
            if f"{app}/{executable}" not in names:
                fail(f"{package.name} has no {app}/{executable}")
            # Signed with the release's profile, or not at all (a release
            # without the iOS signing secrets ships the app unsigned): a
            # profile without a signature, or the reverse, is a broken .ipa.
            signature = [f"{app}/embedded.mobileprovision", f"{app}/_CodeSignature/CodeResources"]
            present = [name for name in signature if name in names]
            if present and len(present) != len(signature):
                fail(f"{package.name} is partly signed: it has {present[0]} but not "
                     f"{next(name for name in signature if name not in names)}")
            if info.get("CFBundleIdentifier") != APP_ID or info.get("CFBundleShortVersionString") != version:
                fail(f"{package.name} holds {info.get('CFBundleIdentifier')} "
                     f"{info.get('CFBundleShortVersionString')}, not {APP_ID} {version}")
        else:
            for required in ("AndroidManifest.xml", "classes.dex"):
                if required not in names:
                    fail(f"{package.name} has no {required}")
            if not any(name.startswith("lib/arm64-v8a/") and name.endswith(".so") for name in names):
                fail(f"{package.name} has no arm64-v8a libraries")
            # The pool holds the package name and versionName; the release
            # job reads them as attributes with aapt2 before uploading.
            strings = manifest_strings(archive.read("AndroidManifest.xml"))
            if APP_ID not in strings or version not in strings:
                fail(f"{package.name}'s manifest does not name {APP_ID} {version}")


def verify_signature(manifest, signature, public_key):
    try:
        from cryptography.exceptions import InvalidSignature
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
    except ImportError:
        fail("verifying latest.json.sig needs the cryptography package")
    try:
        key = Ed25519PublicKey.from_public_bytes(base64.b64decode(public_key, validate=True))
        key.verify(base64.b64decode(signature.strip(), validate=True), SIGNATURE_CONTEXT + manifest)
    except (InvalidSignature, ValueError) as error:
        fail(f"latest.json.sig does not match nsh.json's updater.publicKey ({error or 'invalid'})")


def verify(directory, version, root, skip_mobile=()):
    parse(version)
    for platform in skip_mobile:
        if platform not in MOBILE:
            fail(f"{platform!r} is not a mobile platform ({', '.join(MOBILE)})")
    files = regular_files(directory)
    expected = release_assets(version, skip_mobile)
    if sorted(files) != expected:
        fail(f"release assets differ: missing {sorted(set(expected) - set(files))}, "
             f"unexpected {sorted(set(files) - set(expected))}")
    sums = read_checksums(files["SHA256SUMS"])
    if sorted(sums) != sorted(name for name in expected if name != "SHA256SUMS"):
        fail("SHA256SUMS does not list exactly the release assets")
    for name, digest in sums.items():
        if sha256(files[name]) != digest:
            fail(f"checksum mismatch for {name}")
    for name, platform in archives(version).items():
        app = app_json_in(files[name], platform)
        if app.get("id") != APP_ID or app.get("version") != version:
            fail(f"{name} holds {app.get('id')} {app.get('version')}, not {APP_ID} {version}")
    for name, platform in mobile_packages(version, skip_mobile).items():
        check_mobile(files[name], platform, version)
    raw = files["latest.json"].read_bytes()
    if len(raw) > MAX_MANIFEST:
        fail("latest.json is too large")
    manifest = json.loads(raw)
    if manifest.get("id") != APP_ID or manifest.get("version") != version:
        fail("latest.json names another app or version")
    if not isinstance(manifest.get("notes"), str) or not manifest["notes"].strip():
        fail("latest.json has no release notes")
    platforms = manifest.get("platforms")
    if not isinstance(platforms, dict) or sorted(platforms) != sorted(PLATFORMS):
        fail(f"latest.json platforms are {sorted(platforms or {})}, expected {sorted(PLATFORMS)}")
    for name, platform in archives(version).items():
        entry = platforms[platform]
        url = f"https://github.com/{REPOSITORY}/releases/download/v{version}/{name}"
        if (entry.get("url") != url or entry.get("sha256") != sums[name]
                or entry.get("size") != files[name].stat().st_size):
            fail(f"latest.json's {platform} entry does not match {name}")
    public_key = read_json(root / "nsh.json").get("updater", {}).get("publicKey")
    if not public_key:
        fail("nsh.json has no updater.publicKey")
    updater = read_json(root / "nsh.json")["updater"]
    if updater.get("github") != REPOSITORY:
        fail(f"nsh.json updater.github is not {REPOSITORY}")
    verify_signature(raw, files["latest.json.sig"].read_text(encoding="ascii"), public_key)
    for installer in INSTALLERS:
        if files[installer].read_bytes() != (root / installer).read_bytes():
            fail(f"{installer} is not this revision's {installer}")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--root", type=pathlib.Path, default=ROOT)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("version")
    bump_parser = commands.add_parser("bump")
    bump_parser.add_argument("version")
    checksums_parser = commands.add_parser("checksums")
    checksums_parser.add_argument("directory", type=pathlib.Path)
    verify_parser = commands.add_parser("verify")
    verify_parser.add_argument("directory", type=pathlib.Path)
    verify_parser.add_argument("--version", required=True)
    verify_parser.add_argument("--skip-mobile", action="append", default=[], metavar="PLATFORM",
                               help="leave out a mobile package (a local check of a partial set)")
    args = parser.parse_args(argv)
    root = args.root.resolve()
    try:
        if args.command == "version":
            print(current_version(root))
        elif args.command == "bump":
            for path in bump(root, args.version):
                print(path)
        elif args.command == "checksums":
            write_checksums(args.directory)
        elif args.command == "verify":
            verify(args.directory, args.version, root, args.skip_mobile)
            print(f"verified {len(release_assets(args.version, args.skip_mobile))} assets of {NAME} {args.version}")
    except ReleaseError as error:
        print(f"release: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
