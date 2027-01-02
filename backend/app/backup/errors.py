"""The one error type of the backup package. `code` is the contract with the API and the CLI; `message` is shown to the
user. Neither the message nor `detail` may ever carry a password or a decrypted value."""
from __future__ import annotations


class BackupError(Exception):
    def __init__(self, code: str, message: str, detail: dict | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.detail = detail
