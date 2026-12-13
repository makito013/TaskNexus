"""The Windows -> IANA table (task A1, T16): generated from CLDR, never typed. These tests check it against the tz
database the app ships with (`tzdata`) and against the Windows of this machine (its registry and its own ICU)."""
from __future__ import annotations

import ctypes
import struct
import sys
import zoneinfo
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

import pytest

from app.automation.windows_zones import CLDR_VERSION, WINDOWS_TO_IANA, iana_for_windows

windows_only = pytest.mark.skipif(sys.platform != "win32", reason="reads the Windows registry")
TIME_ZONES_KEY = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Time Zones"
MAX_TOLERATED = 5

# Windows ids the table maps differently from this machine's ICU, and why (the table is the newer source).
ICU_KNOWN_DIFFERENCES = {
    # CLDR moved the golden zone after the 2022 Mexican DST change; older ICU still answers America/Chihuahua.
    "Mountain Standard Time (Mexico)": "CLDR maps it to America/Mazatlan since the 2022 Mexican DST change",
    # CLDR moved Kyrgyzstan's golden zone when Asia/Almaty changed offset (2024).
    "Central Asia Standard Time": "CLDR maps it to Asia/Bishkek since Asia/Almaty moved to UTC+5 (2024)",
    # Windows ids newer than the ICU bundled with Windows: ICU answers nothing.
    "British Columbia Standard Time": "a Windows id newer than the system ICU",
    "Alberta Standard Time": "a Windows id newer than the system ICU",
    "Manitoba Standard Time": "a Windows id newer than the system ICU",
}

# The 20 most common zones of the sample: (Windows id, reason to skip the offset check or None).
COMMON_ZONES = (
    "E. South America Standard Time", "Eastern Standard Time", "Central Standard Time", "Mountain Standard Time",
    "Pacific Standard Time", "GMT Standard Time", "W. Europe Standard Time", "Romance Standard Time",
    "Central Europe Standard Time", "Russian Standard Time", "India Standard Time", "China Standard Time",
    "Tokyo Standard Time", "Korea Standard Time", "AUS Eastern Standard Time", "New Zealand Standard Time",
    "SA Pacific Standard Time", "Argentina Standard Time", "South Africa Standard Time", "UTC",
)


def _registry_zone_ids() -> set[str]:
    import winreg

    names = set()
    with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, TIME_ZONES_KEY) as key:
        index = 0
        while True:
            try:
                names.add(winreg.EnumKey(key, index))
            except OSError:
                return names
            index += 1


def _registry_standard_offset_minutes(windows_id: str) -> int:
    """-(Bias + StandardBias) of the zone's `TZI` value: the standard offset east of UTC, in minutes."""
    import winreg

    with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, rf"{TIME_ZONES_KEY}\{windows_id}") as key:
        raw, _kind = winreg.QueryValueEx(key, "TZI")
    bias, standard_bias, _daylight_bias = struct.unpack_from("<lll", raw)
    return -(bias + standard_bias)


def _iana_standard_offset_minutes(name: str) -> int:
    zone = ZoneInfo(name)
    offsets = [
        datetime(2026, month, 15, 12, tzinfo=timezone.utc).astimezone(zone).utcoffset().total_seconds() / 60
        for month in (1, 7)
    ]
    return int(min(offsets))


def _icu_lookup():
    """`ucal_getTimeZoneIDForWindowsID` of the ICU that ships with Windows, or None when it cannot be loaded."""
    try:
        icu = ctypes.WinDLL("icu.dll")
        function = icu.ucal_getTimeZoneIDForWindowsID
    except (OSError, AttributeError):
        return None
    function.restype = ctypes.c_int32
    function.argtypes = [
        ctypes.c_wchar_p, ctypes.c_int32, ctypes.c_char_p, ctypes.c_wchar_p, ctypes.c_int32,
        ctypes.POINTER(ctypes.c_int),
    ]

    def lookup(windows_id: str) -> str | None:
        buffer = ctypes.create_unicode_buffer(128)
        status = ctypes.c_int(0)
        length = function(windows_id, -1, b"001", buffer, 128, ctypes.byref(status))
        return buffer.value[:length] if status.value <= 0 and length > 0 else None

    return lookup


def test_table_carries_its_cldr_version_and_is_complete():
    assert CLDR_VERSION.startswith("release-")
    assert len(WINDOWS_TO_IANA) >= 140


def test_every_iana_value_loads_with_tzdata():
    available = zoneinfo.available_timezones()
    not_listed = sorted({name for name in WINDOWS_TO_IANA.values() if name not in available})
    # The clock checks membership before loading (contingency C62): a value outside the list would turn the detected
    # zone into `unknown_zone` even though it loads.
    assert not not_listed, not_listed
    for name in WINDOWS_TO_IANA.values():
        ZoneInfo(name)


@pytest.mark.parametrize(("windows_id", "iana"), [
    ("E. South America Standard Time", "America/Sao_Paulo"),
    ("Eastern Standard Time", "America/New_York"),
    ("GMT Standard Time", "Europe/London"),
    ("W. Europe Standard Time", "Europe/Berlin"),
    ("Tokyo Standard Time", "Asia/Tokyo"),
    ("UTC", "Etc/UTC"),
])
def test_pinned_mappings(windows_id, iana):
    assert iana_for_windows(windows_id) == iana


@pytest.mark.parametrize("windows_id", ["Nowhere Standard Time", "", None, "e. south america standard time"])
def test_unknown_windows_id_maps_to_none(windows_id):
    assert iana_for_windows(windows_id) is None


@windows_only
def test_table_keys_exist_in_windows_registry():
    missing = sorted(set(WINDOWS_TO_IANA) - _registry_zone_ids())
    print(f"table ids missing from this Windows: {missing}")
    assert len(missing) <= MAX_TOLERATED, missing


@windows_only
def test_registry_zones_missing_from_table_are_listed():
    absent = sorted(_registry_zone_ids() - set(WINDOWS_TO_IANA))
    # Informative: Windows keeps ids CLDR dropped (for example "Mid-Atlantic Standard Time"); detection of one of
    # them is "undetected" and the user picks the zone on screen.
    print(f"Windows ids without a CLDR mapping: {absent}")
    assert len(absent) <= MAX_TOLERATED, absent


@windows_only
@pytest.mark.parametrize("windows_id", COMMON_ZONES)
def test_standard_offset_matches_registry_bias(windows_id):
    iana = WINDOWS_TO_IANA[windows_id]

    assert _registry_standard_offset_minutes(windows_id) == _iana_standard_offset_minutes(iana)


@windows_only
def test_table_matches_the_windows_icu():
    lookup = _icu_lookup()
    if lookup is None:
        pytest.skip("icu.dll could not be loaded")
    differences = {
        windows_id: (iana, lookup(windows_id))
        for windows_id, iana in WINDOWS_TO_IANA.items() if lookup(windows_id) != iana
    }
    unexplained = {key: value for key, value in differences.items() if key not in ICU_KNOWN_DIFFERENCES}
    print(f"differences from the Windows ICU: {differences}")
    assert len(unexplained) <= MAX_TOLERATED, unexplained
