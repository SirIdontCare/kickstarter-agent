"""Logika bez bazy i bez modelu: limity, doba w Polsce, tytuły rozmów."""

from datetime import datetime, timezone

from app.admin_stats import next_day_start
from app.chats import is_chat_id, title_from
from app.limits import UsageSnapshot, evaluate_limits, start_of_day

NOW = datetime(2026, 11, 30, 15, 0, tzinfo=timezone.utc)


def test_limit_godzinowy_50_przechodzi_51_nie() -> None:
    assert evaluate_limits(UsageSnapshot(49, 0, None), NOW, per_hour=50, per_day=10_000) is None
    oldest = datetime(2026, 11, 30, 14, 20, tzinfo=timezone.utc)
    verdict = evaluate_limits(UsageSnapshot(50, 0, oldest), NOW, per_hour=50, per_day=10_000)
    assert verdict is not None and verdict.kind == "limit_godzinowy" and "za 20 min" in verdict.message


def test_limit_dzienny_osobno_od_godzinowego() -> None:
    verdict = evaluate_limits(UsageSnapshot(1, 10_000, None), NOW, per_hour=50, per_day=10_000)
    assert verdict is not None and verdict.kind == "limit_dzienny" and "Dzienny limit" in verdict.message


def test_doba_od_polnocy_czasu_polskiego() -> None:
    winter = start_of_day(datetime(2026, 11, 30, 22, 30, tzinfo=timezone.utc))
    assert winter.astimezone(timezone.utc) == datetime(2026, 11, 29, 23, 0, tzinfo=timezone.utc)
    summer = start_of_day(datetime(2026, 7, 1, 0, 30, tzinfo=timezone.utc))
    assert summer.astimezone(timezone.utc) == datetime(2026, 6, 30, 22, 0, tzinfo=timezone.utc)


def test_odnowienie_limitu_o_polnocy_takze_w_dniu_zmiany_czasu() -> None:
    def reset(now: datetime) -> datetime:
        return next_day_start(start_of_day(now))

    # Zwykły dzień: 24 godziny.
    assert reset(NOW) == datetime(2026, 11, 30, 23, 0, tzinfo=timezone.utc)
    # 25 października 2026: zmiana czasu na zimowy, doba ma 25 godzin.
    assert reset(datetime(2026, 10, 25, 12, 0, tzinfo=timezone.utc)) == datetime(2026, 10, 25, 23, 0, tzinfo=timezone.utc)
    # 29 marca 2026: zmiana czasu na letni, doba ma 23 godziny.
    assert reset(datetime(2026, 3, 29, 12, 0, tzinfo=timezone.utc)) == datetime(2026, 3, 29, 22, 0, tzinfo=timezone.utc)


def test_numer_rozmowy_i_tytul() -> None:
    assert is_chat_id("0b6f1c1e-4a1b-4c3d-9e8f-123456789abc")
    assert not is_chat_id("1; drop table")
    user = {"id": "1", "role": "user", "parts": [{"type": "text", "text": "Zapisz notatkę o spotkaniu"}]}
    assert title_from([user]) == "Zapisz notatkę o spotkaniu"
    assert title_from([]) == "Nowa rozmowa"
    long = {"id": "1", "role": "user", "parts": [{"type": "text", "text": "x" * 100}]}
    assert len(title_from([long])) == 60
