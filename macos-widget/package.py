"""Build a standalone, per-user macOS Installer package for the build architecture."""

import argparse
import hashlib
import importlib.metadata
import json
import platform
import plistlib
import shutil
import sys
import sysconfig
import tarfile
import tempfile
from pathlib import Path

from build import APP_NAME, BUILD, HOST_ID, SOURCE, VERSION, build, run, sign

ROOT = SOURCE.parent
NODE_VERSION = "22.23.5"
# Published in nodejs.org/dist/v22.23.5/SHASUMS256.txt. Use the official relocatable binary.
RUNTIMES = {
    "arm64": (
        "arm64",
        "e7131995759b61a0170b646010d2ad35a5d37b4cb0d471f3e8317eac6f742f3d",
    ),
    "x86_64": (
        "x64",
        "c53383238206b9ae4db23c5d8a63645e2e753bec8ab51a49cc81939aa64e9422",
    ),
}


def bundle_runtime(app, tmp, archive, identity):
    helpers = app / "Contents/Helpers"
    helpers.mkdir()
    resources = app / "Contents/Resources"
    notices = resources / "Licenses"
    notices.mkdir()
    arch, digest = RUNTIMES[platform.machine()]
    prefix = f"node-v{NODE_VERSION}-darwin-{arch}"
    if not archive:
        archive = tmp / "node.tar.gz"
        run(
            "curl",
            "--fail",
            "--location",
            "--silent",
            "--show-error",
            "--retry",
            "3",
            "-o",
            archive,
            f"https://nodejs.org/dist/v{NODE_VERSION}/{prefix}.tar.gz",
        )
    if hashlib.sha256(archive.read_bytes()).hexdigest() != digest:
        raise ValueError("Node archive checksum mismatch")
    with tarfile.open(archive) as tar:
        for member, target in [
            ("bin/node", helpers / "node"),
            ("LICENSE", notices / "Node.txt"),
        ]:
            with (
                tar.extractfile(f"{prefix}/{member}") as src,
                target.open("wb") as dest,
            ):
                shutil.copyfileobj(src, dest)
    (helpers / "node").chmod(0o755)
    entitlements = tmp / "node-entitlements.plist"
    entitlements.write_bytes(plistlib.dumps({"com.apple.security.cs.allow-jit": True}))
    sign(helpers / "node", identity, entitlements, hardened=True)

    version = json.loads((ROOT / "package.json").read_text())["version"]
    metadata = tmp / "server-inputs.json"
    run(
        ROOT / "node_modules/.bin/esbuild",
        ROOT / "extension/server/entry.ts",
        "--bundle",
        "--platform=node",
        "--target=node18",
        "--format=cjs",
        "--minify",
        "--legal-comments=eof",
        f"--define:__APP_VERSION__={json.dumps(version)}",
        f"--metafile={metadata}",
        f"--outfile={resources / 'connector.cjs'}",
    )
    shutil.copyfile(ROOT / "LICENSE", notices / "Connector.txt")
    for item in json.loads(metadata.read_text())["inputs"]:
        path = Path(item).resolve()
        if ROOT / "node_modules" not in path.parents:
            continue
        for parent in path.parents:
            if (parent / "package.json").is_file():
                licenses = [
                    p
                    for p in parent.iterdir()
                    if p.is_file()
                    and p.name.lower().startswith(
                        ("license", "licence", "copying", "notice")
                    )
                ]
                if licenses:
                    for license_file in licenses:
                        name = str(
                            license_file.relative_to(ROOT / "node_modules")
                        ).replace("/", "-")
                        dest = notices / name
                        if not dest.exists():
                            shutil.copyfile(license_file, dest)
                    break
            if parent == ROOT / "node_modules":
                break

    # Sign both the bootloader and the libraries inside its archive for hardened runtime.
    run(
        sys.executable,
        "-m",
        "PyInstaller",
        "--clean",
        "--noconfirm",
        "--onefile",
        "--noupx",
        "--name",
        "widget-feed",
        "--distpath",
        helpers,
        "--specpath",
        tmp,
        "--workpath",
        tmp / "freeze",
        *(["--codesign-identity", identity] if identity else []),
        SOURCE / "refresh.py",
    )
    shutil.copyfile(
        Path(sysconfig.get_path("stdlib")) / "LICENSE.txt", notices / "Python.txt"
    )
    dist = importlib.metadata.distribution("pyinstaller")
    license_file = next(p for p in dist.files if p.name == "COPYING.txt")
    shutil.copyfile(dist.locate_file(license_file), notices / "PyInstaller.txt")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--node-archive", type=Path, help="Use a cached official Node archive"
    )
    parser.add_argument("--app-identity", help="Developer ID Application certificate")
    parser.add_argument(
        "--installer-identity", help="Developer ID Installer certificate"
    )
    parser.add_argument(
        "--notary-profile",
        help="Submit, staple and validate with a notarytool keychain profile",
    )
    args = parser.parse_args()
    arch = platform.machine()
    if sys.platform != "darwin" or arch not in RUNTIMES:
        parser.error("Build on an arm64 or x86_64 Mac")
    if bool(args.app_identity) != bool(args.installer_identity) or (
        args.notary_profile and not args.app_identity
    ):
        parser.error("For signing, specify both Developer ID identities")
    BUILD.mkdir(parents=True, exist_ok=True)
    name = f"Reichman-Courses-{VERSION}-{arch}{'' if args.app_identity else '-unsigned'}.pkg"
    with tempfile.TemporaryDirectory(dir=BUILD) as staging:
        tmp = Path(staging)
        payload = tmp / "payload"
        build(
            app=payload / "Applications" / APP_NAME,
            identity=args.app_identity,
            prepare_runtime=lambda app: bundle_runtime(
                app, tmp, args.node_archive, args.app_identity
            ),
        )
        # Disable bundle relocation so an older copy or a mounted build cannot redirect an upgrade.
        components = tmp / "components.plist"
        run("pkgbuild", "--analyze", "--root", payload, components)
        records = plistlib.loads(components.read_bytes())
        for record in records:
            record["BundleIsRelocatable"] = False
        components.write_bytes(plistlib.dumps(records))
        pkg_id = HOST_ID + ".pkg"
        run(
            "pkgbuild",
            "--root",
            payload,
            "--component-plist",
            components,
            "--identifier",
            pkg_id,
            "--version",
            VERSION,
            "--install-location",
            "/",
            tmp / "payload.pkg",
        )
        distribution = tmp / "Distribution.xml"
        distribution.write_text(f"""<installer-gui-script minSpecVersion="2">
  <title>Reichman Courses</title>
  <domains enable_anywhere="false" enable_currentUserHome="true" enable_localSystem="false"/>
  <options customize="never" hostArchitectures="{arch}"/>
  <volume-check><allowed-os-versions><os-version min="14.0"/></allowed-os-versions></volume-check>
  <conclusion file="Finished.html"/>
  <choices-outline><line choice="widget"/></choices-outline>
  <choice id="widget" visible="false"><pkg-ref id="{pkg_id}"/></choice>
  <pkg-ref id="{pkg_id}" version="{VERSION}">payload.pkg</pkg-ref>
</installer-gui-script>""")
        installer_resources = tmp / "installer-resources"
        installer_resources.mkdir()
        (installer_resources / "Finished.html").write_text(
            "<html><body><h2>Open Reichman Courses</h2><p>In Finder, press Shift–Command–H, "
            "open Applications, then open Reichman Courses and choose Connect accounts. "
            "Piazza is optional.</p><p>Right-click the desktop, choose Edit Widgets and search "
            "for Reichman Courses.</p></body></html>",
            encoding="utf8",
        )
        out = tmp / name
        run(
            "productbuild",
            "--distribution",
            distribution,
            "--package-path",
            tmp,
            "--resources",
            installer_resources,
            *(
                ["--sign", args.installer_identity, "--timestamp"]
                if args.installer_identity
                else []
            ),
            out,
        )
        if args.notary_profile:
            run(
                "xcrun",
                "notarytool",
                "submit",
                out,
                "--keychain-profile",
                args.notary_profile,
                "--wait",
            )
            run("xcrun", "stapler", "staple", out)
            run("xcrun", "stapler", "validate", out)
            run("spctl", "--assess", "--type", "install", "--verbose=2", out)
        out.replace(BUILD / name)
    print(BUILD / name)


if __name__ == "__main__":
    main()
