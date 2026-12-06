import os
import sys
import json
import base64
import hashlib
import secrets
from pathlib import Path
from typing import Dict, Optional

SERVICE_NAME = "vesper"

KEY_ALIASES = {
    "hf_token": ["HF_TOKEN", "HUGGINGFACE_TOKEN"],
    "kaggle_username": ["KAGGLE_USERNAME"],
    "kaggle_key": ["KAGGLE_KEY"],
    "dataworld_token": ["DW_AUTH_TOKEN"],
}

try:
    import keyring  # type: ignore
    HAS_KEYRING = True
except Exception:
    HAS_KEYRING = False

try:
    from cryptography.fernet import Fernet, InvalidToken  # type: ignore
    HAS_FERNET = True
except Exception:
    HAS_FERNET = False


def _config_path() -> Path:
    return Path.home() / ".vesper" / "config.toml"


def _secret_path() -> Path:
    return Path.home() / ".vesper" / ".config_key"


def _ensure_parent(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)


def _read_fallback_toml() -> Dict[str, str]:
    path = _config_path()
    if not path.exists():
        return {}

    values: Dict[str, str] = {}
    in_keys = False
    method = ""

    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("[") and line.endswith("]"):
            in_keys = (line == "[keys]")
            continue
        if line.startswith("method") and "=" in line:
            method = line.split("=", 1)[1].strip().strip('"').strip("'")
            continue
        if not in_keys or "=" not in line:
            continue

        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip().strip('"').strip("'")
        values[key] = val

    if method:
        values["__method__"] = method

    return values


def _get_or_create_local_secret() -> str:
    secret_file = _secret_path()
    _ensure_parent(secret_file)

    if secret_file.exists():
        return secret_file.read_text(encoding="utf-8").strip()

    secret = base64.urlsafe_b64encode(secrets.token_bytes(32)).decode("utf-8")
    secret_file.write_text(secret, encoding="utf-8")
    try:
        os.chmod(secret_file, 0o600)
    except Exception:
        pass
    return secret


def _xor_encrypt(plain: str, secret: str) -> str:
    key = hashlib.sha256(secret.encode("utf-8")).digest()
    data = plain.encode("utf-8")
    out = bytes([data[i] ^ key[i % len(key)] for i in range(len(data))])
    return base64.urlsafe_b64encode(out).decode("utf-8")


def _xor_decrypt(cipher_text: str, secret: str) -> str:
    key = hashlib.sha256(secret.encode("utf-8")).digest()
    data = base64.urlsafe_b64decode(cipher_text.encode("utf-8"))
    out = bytes([data[i] ^ key[i % len(key)] for i in range(len(data))])
    return out.decode("utf-8")


def _encrypt_value(value: str, secret: str) -> Dict[str, str]:
    if HAS_FERNET:
        token = Fernet(secret.encode("utf-8")).encrypt(value.encode("utf-8")).decode("utf-8")
        return {"method": "fernet", "value": token}
    # fallback encryption (weaker than fernet, but still not plaintext)
    return {"method": "xor", "value": _xor_encrypt(value, secret)}


def _decrypt_value(value: str, method: str, secret: str) -> Optional[str]:
    try:
        if method == "fernet" and HAS_FERNET:
            return Fernet(secret.encode("utf-8")).decrypt(value.encode("utf-8")).decode("utf-8")
        if method == "xor":
            return _xor_decrypt(value, secret)
        return None
    except InvalidToken:
        return None
    except Exception:
        return None


def _write_fallback_toml(values: Dict[str, str]) -> None:
    path = _config_path()
    _ensure_parent(path)

    method = values.get("__method__", "fernet" if HAS_FERNET else "xor")
    lines = [
        "# Vesper optional API keys fallback storage",
        "# Encrypted fallback (keyring is preferred)",
        "[meta]",
        f'method = "{method}"',
        "[keys]",
    ]
    for key in sorted(values.keys()):
        if key.startswith("__"):
            continue
        val = str(values[key]).replace('"', '\\"')
        lines.append(f'{key} = "{val}"')

    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def _get_from_env(name: str) -> Optional[str]:
    for env_key in KEY_ALIASES.get(name, []):
        val = os.getenv(env_key)
        if val:
            return val
    return None


def get_key(name: str) -> Optional[str]:
    # 1) keyring (secure)
    if HAS_KEYRING:
        try:
            val = keyring.get_password(SERVICE_NAME, name)
            if val:
                return val
        except Exception:
            pass

    # 2) encrypted fallback config.toml
    fallback = _read_fallback_toml()
    enc = fallback.get(name)
    if enc:
        secret = _get_or_create_local_secret()
        method = fallback.get("__method__", "fernet" if HAS_FERNET else "xor")
        dec = _decrypt_value(enc, method, secret)
        if dec:
            return dec

    # 3) env vars (fallback only)
    env_val = _get_from_env(name)
    if env_val:
        return env_val
    return None


def set_key(name: str, value: str) -> Dict[str, str]:
    if not value:
        return {"ok": "false", "method": "none", "error": "Empty value"}

    if HAS_KEYRING:
        try:
            keyring.set_password(SERVICE_NAME, name, value)
            return {"ok": "true", "method": "keyring"}
        except Exception:
            pass

    fallback = _read_fallback_toml()
    secret = _get_or_create_local_secret()
    enc = _encrypt_value(value, secret)
    fallback["__method__"] = enc["method"]
    fallback[name] = enc["value"]
    _write_fallback_toml(fallback)
    return {"ok": "true", "method": f'toml:{enc["method"]}'}


def has_key(name: str) -> bool:
    return bool(get_key(name))


def get_all() -> Dict[str, Optional[str]]:
    return {
        "hf_token": get_key("hf_token"),
        "kaggle_username": get_key("kaggle_username"),
        "kaggle_key": get_key("kaggle_key"),
        "dataworld_token": get_key("dataworld_token"),
    }


def _print_json(data):
    print(json.dumps(data))


def main() -> None:
    if len(sys.argv) < 2:
        _print_json({
            "ok": False,
            "error": "Usage: config.py <get|set|has|all> [name] [value]",
        })
        sys.exit(1)

    cmd = sys.argv[1].lower()

    if cmd == "all":
        _print_json({"ok": True, "data": get_all()})
        return

    if len(sys.argv) < 3:
        _print_json({"ok": False, "error": "Missing key name"})
        sys.exit(1)

    name = sys.argv[2]

    if cmd == "get":
        _print_json({"ok": True, "name": name, "value": get_key(name)})
        return

    if cmd == "has":
        _print_json({"ok": True, "name": name, "value": has_key(name)})
        return

    if cmd == "set":
        if len(sys.argv) < 4:
            _print_json({"ok": False, "error": "Missing value for set"})
            sys.exit(1)
        value = sys.argv[3]
        result = set_key(name, value)
        _print_json({"ok": result.get("ok") == "true", "name": name, "method": result.get("method"), "error": result.get("error")})
        return

    _print_json({"ok": False, "error": f"Unknown command: {cmd}"})
    sys.exit(1)


if __name__ == "__main__":
    main()
