#!/usr/bin/env python3
"""iOS signing for the TestFlight workflow (adapted from Champion Training's tools/ios/signing.py). Two commands.

  secrets   Run once from a computer (needs only GitHub access). Generates
            the signing private key and stores it, the App Store Connect API
            key and the Team ID as GitHub Actions secrets. Nothing is kept
            on disk or in the repo.

              python3 tools/ios/signing.py secrets \
                  --key-id ABC123DEFG --issuer-id 00000000-0000-... \
                  --p8 /path/to/AuthKey_ABC123DEFG.p8 --team-id 1A2B3C4D5E

  ensure    Run by the GitHub job on every build. Talks to the App Store
            Connect API: makes sure the bundle ID (with the capabilities the app
            needs, e.g. HealthKit), an Apple Distribution
            certificate for our private key and the App Store provisioning
            profile exist (creating or renewing them when missing or
            expired), then writes dist.p12 and profile.mobileprovision into
            --out for the job to install.

Because `ensure` renews things itself, an expired certificate (they last a
year) fixes itself on the next build. Re-run `secrets` only if the private
key or the API key has to be replaced.

Needs: pip install pyjwt cryptography (and pynacl for `secrets`).
"""
import argparse, base64, datetime, json, os, pathlib, secrets as pysecrets, sys, time
import urllib.error, urllib.parse, urllib.request

import jwt
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.serialization import pkcs12
from cryptography.x509.oid import NameOID

ROOT = pathlib.Path(__file__).resolve().parents[2]
REPO = "ChampionPTP/TommyJohnRehab"  # change if the repo lives elsewhere
BUNDLE_ID = "pt.champ.tjrehab"  # keep in step with capacitor.config.json
PROFILE_NAME = "Champion Tommy John App Store"
# The rest timer's lock screen / Dynamic Island widget (from Champion Training), built into the app.
EXTENSIONS = [
    ("pt.champ.tjrehab.RestTimerWidget", "Champion Tommy John Rest Timer",
     "Champion Tommy John Rest Timer App Store", "profile-RestTimerWidget.mobileprovision"),
]
# No special capabilities (HealthKit etc.) needed.
CAPABILITIES = ["APPLE_ID_AUTH"]  # Sign in with Apple (already on for pt.champ.tjrehab)
ASC = "https://api.appstoreconnect.apple.com/v1"


def call(method, url, token, body=None):
    req = urllib.request.Request(
        url, method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json",
                 "Accept": "application/vnd.github+json" if "github" in url else "application/json"})
    try:
        with urllib.request.urlopen(req) as r:
            raw = r.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        sys.exit(f"{method} {url} -> {e.code}\n{e.read().decode()[:2000]}")


def key_bytes(value):
    """A key secret may hold the PEM text itself or its base64."""
    value = value.strip()
    return value.encode() if "-----BEGIN" in value else base64.b64decode(value)


def q(params):
    return urllib.parse.urlencode(params)


# ---------------------------------------------------------------- secrets

def cmd_secrets(a):
    from nacl import encoding, public
    gh = (ROOT / ".deploy-token").read_text().strip()
    p8 = pathlib.Path(a.p8).read_text()
    pub = call("GET", f"https://api.github.com/repos/{REPO}/actions/secrets/public-key", gh)
    box = public.SealedBox(public.PublicKey(pub["key"].encode(), encoding.Base64Encoder()))

    def put(name, value):
        enc = base64.b64encode(box.encrypt(value.encode())).decode()
        call("PUT", f"https://api.github.com/repos/{REPO}/actions/secrets/{name}", gh,
             {"encrypted_value": enc, "key_id": pub["key_id"]})
        print(f"  secret {name} set")

    put("APPLE_TEAM_ID", a.team_id)
    put("ASC_KEY_ID", a.key_id)
    put("ASC_ISSUER_ID", a.issuer_id)
    put("ASC_KEY_P8_BASE64", base64.b64encode(p8.encode()).decode())
    if a.keep_signing_key:
        print("  signing key left as is")
    else:
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                serialization.NoEncryption())
        put("IOS_DIST_KEY_PEM_BASE64", base64.b64encode(pem).decode())
    print("done")


# ----------------------------------------------------------------- ensure

def ensure_profile(tok, name, bundle, cert, caps_changed):
    """The App Store profile called `name` for this bundle ID and certificate: reused if good, else (re)made."""
    profile = None
    for p in call("GET", f"{ASC}/profiles?" + q({"filter[name]": name, "limit": 200}), tok)["data"]:
        if p["attributes"]["name"] != name:
            continue
        certs = call("GET", f"{ASC}/profiles/{p['id']}/certificates", tok)["data"]
        if not caps_changed and p["attributes"]["profileState"] == "ACTIVE" and any(c["id"] == cert["id"] for c in certs):
            profile = p
        else:
            call("DELETE", f"{ASC}/profiles/{p['id']}", tok)
            print(f"stale profile removed ({name})")
    if profile is None:
        profile = call("POST", f"{ASC}/profiles", tok, {"data": {
            "type": "profiles",
            "attributes": {"name": name, "profileType": "IOS_APP_STORE"},
            "relationships": {"bundleId": {"data": {"type": "bundleIds", "id": bundle["id"]}},
                              "certificates": {"data": [{"type": "certificates", "id": cert["id"]}]}}}})["data"]
        print(f"provisioning profile created ({name})")
    print(f"profile: {profile['attributes']['name']} (expires {profile['attributes']['expirationDate'][:10]})")
    return profile


def cmd_ensure(a):
    env = os.environ
    p8 = key_bytes(env["ASC_KEY_P8_BASE64"]).decode()
    key = serialization.load_pem_private_key(key_bytes(env["IOS_DIST_KEY_PEM_BASE64"]), None)
    now = int(time.time())
    tok = jwt.encode({"iss": env["ASC_ISSUER_ID"], "iat": now, "exp": now + 900,
                      "aud": "appstoreconnect-v1"}, p8, algorithm="ES256",
                     headers={"kid": env["ASC_KEY_ID"]})
    out = pathlib.Path(a.out)
    out.mkdir(parents=True, exist_ok=True)

    # bundle ID
    found = [b for b in call("GET", f"{ASC}/bundleIds?" + q({"filter[identifier]": BUNDLE_ID}), tok)["data"]
             if b["attributes"]["identifier"] == BUNDLE_ID]
    if found:
        bundle = found[0]
    else:
        bundle = call("POST", f"{ASC}/bundleIds", tok, {"data": {"type": "bundleIds", "attributes": {
            "identifier": BUNDLE_ID, "name": "Champion Tommy John", "platform": "IOS"}}})["data"]
        print("bundle ID registered")

    # capabilities the app's entitlements file asks for
    have = {c["attributes"]["capabilityType"]
            for c in call("GET", f"{ASC}/bundleIds/{bundle['id']}/bundleIdCapabilities", tok)["data"]}
    caps_changed = False
    for cap in CAPABILITIES:
        if cap in have:
            continue
        call("POST", f"{ASC}/bundleIdCapabilities", tok, {"data": {
            "type": "bundleIdCapabilities", "attributes": {"capabilityType": cap},
            "relationships": {"bundleId": {"data": {"type": "bundleIds", "id": bundle["id"]}}}}})
        caps_changed = True
        print(f"capability {cap} enabled")

    # distribution certificate that belongs to our private key
    mine = key.public_key().public_numbers()
    soon = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(days=14)
    cert = None
    for c in call("GET", f"{ASC}/certificates?" + q({"filter[certificateType]": "DISTRIBUTION", "limit": 200}), tok)["data"]:
        x = x509.load_der_x509_certificate(base64.b64decode(c["attributes"]["certificateContent"]))
        if x.public_key().public_numbers() == mine and x.not_valid_after_utc > soon:
            cert, cert_x509 = c, x
            break
    if cert is None:
        csr = x509.CertificateSigningRequestBuilder().subject_name(x509.Name([
            x509.NameAttribute(NameOID.COMMON_NAME, "Champion Tommy John CI"),
            x509.NameAttribute(NameOID.COUNTRY_NAME, "US")])).sign(key, hashes.SHA256())
        cert = call("POST", f"{ASC}/certificates", tok, {"data": {"type": "certificates", "attributes": {
            "certificateType": "DISTRIBUTION",
            "csrContent": csr.public_bytes(serialization.Encoding.PEM).decode()}}})["data"]
        cert_x509 = x509.load_der_x509_certificate(base64.b64decode(cert["attributes"]["certificateContent"]))
        print("distribution certificate created")
    print(f"certificate: {cert['attributes']['name']} (expires {cert['attributes']['expirationDate'][:10]})")

    # App Store profile containing that certificate
    profile = ensure_profile(tok, PROFILE_NAME, bundle, cert, caps_changed)

    # the same for each app extension (bundle ID, then its profile)
    extension_profiles = []
    for identifier, name, profile_name, filename in EXTENSIONS:
        found = [b for b in call("GET", f"{ASC}/bundleIds?" + q({"filter[identifier]": identifier}), tok)["data"]
                 if b["attributes"]["identifier"] == identifier]
        if found:
            ext_bundle = found[0]
        else:
            ext_bundle = call("POST", f"{ASC}/bundleIds", tok, {"data": {"type": "bundleIds", "attributes": {
                "identifier": identifier, "name": name, "platform": "IOS"}}})["data"]
            print(f"bundle ID {identifier} registered")
        extension_profiles.append((filename, ensure_profile(tok, profile_name, ext_bundle, cert, False)))

    # files for the job. macOS `security import` only reads legacy PKCS#12 encryption.
    password = pysecrets.token_urlsafe(18)
    enc = (serialization.PrivateFormat.PKCS12.encryption_builder().kdf_rounds(20000)
           .key_cert_algorithm(pkcs12.PBES.PBESv1SHA1And3KeyTripleDESCBC)
           .hmac_hash(hashes.SHA1()).build(password.encode()))
    (out / "dist.p12").write_bytes(
        pkcs12.serialize_key_and_certificates(b"Champion Tommy John CI", key, cert_x509, None, enc))
    (out / "dist.p12.password").write_text(password)
    (out / "profile.mobileprovision").write_bytes(base64.b64decode(profile["attributes"]["profileContent"]))
    for filename, ext_profile in extension_profiles:
        (out / filename).write_bytes(base64.b64decode(ext_profile["attributes"]["profileContent"]))
    print(f"wrote dist.p12, profile.mobileprovision and {len(extension_profiles)} extension profile(s) to {out}")


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("secrets")
    s.add_argument("--key-id", required=True)
    s.add_argument("--issuer-id", required=True)
    s.add_argument("--p8", required=True)
    s.add_argument("--team-id", required=True)
    s.add_argument("--keep-signing-key", action="store_true",
                   help="only refresh the API key / team ID secrets")
    s.set_defaults(fn=cmd_secrets)
    e = sub.add_parser("ensure")
    e.add_argument("--out", required=True)
    e.set_defaults(fn=cmd_ensure)
    a = ap.parse_args()
    a.fn(a)


if __name__ == "__main__":
    main()
