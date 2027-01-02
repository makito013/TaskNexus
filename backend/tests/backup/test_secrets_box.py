import base64
import time
from dataclasses import replace

import pytest

from app.backup import secrets_box
from app.backup.errors import BackupError
from app.backup.secrets_box import CorruptSecrets, KdfParams, WrongPassword, decrypt, encrypt

PASSWORD = "correct horse battery"
PAYLOAD = {"agents": {"claude-1": '{"TOKEN": "çedilha-☃"}'}, "vapid": {"id": 1}, "env_secrets": {}}
AAD = b"manifest-hash"


@pytest.fixture(scope="module")
def box():
    return encrypt(PAYLOAD, PASSWORD, aad=AAD)


def test_roundtrip_with_the_documented_parameters(box):
    blob, params = box

    assert (params.n, params.r, params.p) == (2 ** 17, 8, 1)
    assert (len(params.salt), len(params.nonce)) == (16, 12)
    assert b"TOKEN" not in blob
    assert decrypt(blob, PASSWORD, params, aad=AAD) == PAYLOAD


def test_parameters_survive_the_manifest(box):
    blob, params = box

    assert decrypt(blob, PASSWORD, KdfParams.from_dict(params.to_dict()), aad=AAD) == PAYLOAD


def test_wrong_password(box):
    blob, params = box

    with pytest.raises(WrongPassword) as error:
        decrypt(blob, "another password", params, aad=AAD)

    assert error.value.code == "wrong_password"
    assert "another password" not in repr(error.value)


def test_changed_aad_or_content_is_refused(box):
    blob, params = box

    with pytest.raises(WrongPassword):
        decrypt(blob, PASSWORD, params, aad=b"another manifest")
    with pytest.raises(WrongPassword):
        decrypt(blob[:-1] + bytes([blob[-1] ^ 1]), PASSWORD, params, aad=AAD)


def test_truncated_content_is_corrupt(box):
    _blob, params = box

    with pytest.raises(CorruptSecrets):
        decrypt(b"short", PASSWORD, params, aad=AAD)


def test_salt_nonce_and_content_are_new_on_every_encryption(box):
    blob, params = box
    other_blob, other = encrypt(PAYLOAD, PASSWORD, aad=AAD)

    assert params.salt != other.salt
    assert params.nonce != other.nonce
    assert blob != other_blob


@pytest.mark.parametrize("change", [
    {"n": 2 ** 13}, {"n": 2}, {"n": 2 ** 18}, {"n": 2 ** 14 + 1}, {"n": 0}, {"n": -1}, {"r": 1}, {"r": 64}, {"p": 0},
    {"p": 1000},
])
def test_forged_kdf_is_refused_before_deriving(box, monkeypatch, change):
    blob, params = box
    monkeypatch.setattr(secrets_box.hashlib, "scrypt", lambda *args, **kwargs: pytest.fail("derived a key"))

    with pytest.raises(BackupError) as error:
        decrypt(blob, PASSWORD, replace(params, **change), aad=AAD)

    assert error.value.code == "unsupported_kdf"


@pytest.mark.parametrize("change", [
    {"kdf": "pbkdf2"}, {"cipher": "none"}, {"aad": "none"}, {"n": "131072"}, {"n": True}, {"salt_b64": "!!"},
    {"salt_b64": None}, {"salt_b64": "AAAA"}, {"nonce_b64": base64.b64encode(b"short").decode()},
])
def test_malformed_parameters_are_a_value_error(box, change):
    with pytest.raises(ValueError):
        KdfParams.from_dict({**box[1].to_dict(), **change})


def test_composed_and_decomposed_accents_are_the_same_password():
    blob, params = encrypt(PAYLOAD, "sen\u0303ha-forte", aad=AAD)

    assert decrypt(blob, "se\u00f1ha-forte", params, aad=AAD) == PAYLOAD


def test_derivation_is_fast_enough_for_a_request():
    """Also fails when `maxmem` is forgotten: `hashlib` refuses 128 MiB by default."""
    started = time.perf_counter()
    encrypt({}, PASSWORD, aad=AAD)

    assert time.perf_counter() - started < 5


def test_repr_hides_salt_and_nonce(box):
    text = repr(box[1])

    assert "salt" not in text and "nonce" not in text
