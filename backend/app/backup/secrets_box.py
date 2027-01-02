"""The encrypted part of a backup: a password, scrypt and AES-256-GCM.

`cryptography` is imported inside the functions that need it, as in `app.vapid_keys`: the app must still start on a
machine without it. No password, key or decrypted value may reach a log, a `repr` or an exception of this module.
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import json
import os
import unicodedata
from dataclasses import dataclass, field
from typing import Any

from app.backup.errors import BackupError

KDF_NAME = "scrypt"
CIPHER_NAME = "AES-256-GCM"
AAD_NAME = "sha256(manifest-without-secrets)"
SCRYPT_N = 2 ** 17
SCRYPT_R = 8
SCRYPT_P = 1
# What an import accepts. Below the minimum, a forged backup would make the password cheap to guess; above what this
# version writes, it would only burn memory and CPU.
MIN_SCRYPT_N = 2 ** 14
# scrypt needs 128 * n * r bytes (128 MiB here) and `hashlib` refuses anything above 32 MiB unless told otherwise.
SCRYPT_MAXMEM = 2 ** 28
KEY_BYTES = 32
SALT_BYTES = 16
NONCE_BYTES = 12
TAG_BYTES = 16


class WrongPassword(BackupError):
    """The password does not open the secrets, or they (or the manifest they are bound to) were changed: AES-GCM
    cannot tell one from the other."""

    def __init__(self) -> None:
        super().__init__("wrong_password", "A senha não abre os segredos deste backup.")


class CorruptSecrets(BackupError):
    def __init__(self) -> None:
        super().__init__("corrupt_secrets", "Os segredos deste backup estão corrompidos.")


@dataclass(frozen=True)
class KdfParams:
    n: int
    r: int
    p: int
    salt: bytes = field(repr=False)
    nonce: bytes = field(repr=False)

    def to_dict(self) -> dict[str, Any]:
        return {
            "kdf": KDF_NAME, "n": self.n, "r": self.r, "p": self.p,
            "salt_b64": base64.b64encode(self.salt).decode("ascii"),
            "cipher": CIPHER_NAME, "nonce_b64": base64.b64encode(self.nonce).decode("ascii"),
            "aad": AAD_NAME,
        }

    @classmethod
    def from_dict(cls, raw: dict[str, Any]) -> "KdfParams":
        """The parameters written in a manifest. Only their form is checked here (ValueError); `decrypt` refuses the
        values this version does not accept."""
        numbers = [raw.get(name) for name in ("n", "r", "p")]
        if any(type(number) is not int for number in numbers):
            raise ValueError("n, r and p must be integers")
        if raw.get("kdf") != KDF_NAME or raw.get("cipher") != CIPHER_NAME or raw.get("aad") != AAD_NAME:
            raise ValueError("unknown kdf, cipher or aad")
        salt, nonce = _decode(raw.get("salt_b64")), _decode(raw.get("nonce_b64"))
        if len(salt) != SALT_BYTES or len(nonce) != NONCE_BYTES:
            raise ValueError("salt or nonce with the wrong size")
        return cls(*numbers, salt=salt, nonce=nonce)


def _decode(text: Any) -> bytes:
    if not isinstance(text, str):
        raise ValueError("expected base64 text")
    try:
        return base64.b64decode(text, validate=True)
    except binascii.Error:
        raise ValueError("invalid base64") from None


def _check_strength(params: KdfParams) -> None:
    n = params.n
    if not (MIN_SCRYPT_N <= n <= SCRYPT_N and n & (n - 1) == 0 and params.r == SCRYPT_R and params.p == SCRYPT_P):
        raise BackupError(
            "unsupported_kdf", "A proteção por senha deste backup não é aceita.",
            {"n": n, "r": params.r, "p": params.p},
        )


def _derive_key(password: str, params: KdfParams) -> bytes:
    # The same accented password can reach us composed or decomposed, depending on the system it was typed on.
    encoded = unicodedata.normalize("NFC", password).encode("utf-8", "surrogatepass")
    return hashlib.scrypt(
        encoded, salt=params.salt, n=params.n, r=params.r, p=params.p, maxmem=SCRYPT_MAXMEM, dklen=KEY_BYTES,
    )


def encrypt(payload: dict[str, Any], password: str, *, aad: bytes) -> tuple[bytes, KdfParams]:
    """`payload` as JSON, encrypted with a fresh salt and nonce and bound to `aad`."""
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    params = KdfParams(SCRYPT_N, SCRYPT_R, SCRYPT_P, salt=os.urandom(SALT_BYTES), nonce=os.urandom(NONCE_BYTES))
    plain = json.dumps(payload).encode("utf-8")
    return AESGCM(_derive_key(password, params)).encrypt(params.nonce, plain, aad), params


def decrypt(blob: bytes, password: str, params: KdfParams, *, aad: bytes) -> dict[str, Any]:
    from cryptography.exceptions import InvalidTag
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    _check_strength(params)
    if len(blob) <= TAG_BYTES:
        raise CorruptSecrets()
    try:
        plain = AESGCM(_derive_key(password, params)).decrypt(params.nonce, blob, aad)
    except InvalidTag:
        raise WrongPassword() from None
    try:
        payload = json.loads(plain)
    except ValueError:
        # `from None`: the JSON error carries the decrypted text.
        raise CorruptSecrets() from None
    if not isinstance(payload, dict):
        raise CorruptSecrets()
    return payload
