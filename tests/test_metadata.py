"""Tag and cover-art round-trips for every supported format."""

import base64

import pytest
from mutagen import File
from mutagen.flac import Picture
from mutagen.id3 import SYLT, TPE1, Encoding

from formats import FORMATS, SUPPORTED_EXTENSIONS
from metadata_extractor import extract_metadata, read_only_metadata
from metadata_writer import (
    delete_cover_art,
    delete_metadata_field,
    update_file_metadata,
    update_file_picture,
)
from tag_backends import FIELD_SCHEMA, empty_metadata


# One value per canonical field. Dates, numbers and LRC text are deliberately
# realistic because the backends convert them (MP4 number pairs, SYLT events).
FIELD_VALUES = {
    "title": "Title Value",
    "album": "Album Value",
    "artist": "Artist Value",
    "albumArtist": "Album Artist",
    "trackNumber": "3",
    "diskNumber": "2",
    "date": "2024-05-01",
    "genre": "Rock",
    "comment": "A comment",
    "description": "A description",
    "composer": "Composer Name",
    "publisher": "Publisher Name",
    "releaseType": "Album",
    "lyrics": "[00:12.00] First line\n[01:02.50] Second line",
    "unsyncedLyrics": "Plain line one\nPlain line two",
}

COVER_BYTES = {
    "image/jpeg": b"\xff\xd8\xff\xe0" + b"jpeg-cover",
    "image/png": b"\x89PNG\r\n\x1a\n" + b"png-cover",
    "image/gif": b"GIF89a" + b"gif-cover",
    "image/bmp": b"BM" + b"bmp-cover",
    "image/webp": b"RIFF" + (4).to_bytes(4, "little") + b"WEBP" + b"webp-cover",
}

BACKEND_EXTENSIONS = {
    "id3": (".mp3", ".wav", ".aiff", ".aif"),
    "flac": (".flac",),
    "vorbis": (".ogg", ".oga", ".opus"),
    "mp4": (".m4a", ".m4b"),
}


def test_field_schema_matches_the_empty_payload():
    assert set(FIELD_SCHEMA) == set(empty_metadata()) - {"customFields"}
    assert set(FIELD_VALUES) == set(FIELD_SCHEMA)


def test_formats_registry_covers_every_backend_family():
    extensions = {
        extension for values in BACKEND_EXTENSIONS.values() for extension in values
    }
    assert extensions == set(SUPPORTED_EXTENSIONS)
    assert {audio_format.family for audio_format in FORMATS} == set(
        BACKEND_EXTENSIONS
    )


def test_read_only_metadata_shape(tmp_path):
    result = read_only_metadata(tmp_path / "notes.pdf")

    assert result["readOnly"] is True
    assert result["supported"] is False
    assert result["format"] == "PDF"
    assert result["customFields"] == []
    assert set(result) >= set(FIELD_SCHEMA)


@pytest.mark.parametrize("extension", SUPPORTED_EXTENSIONS)
@pytest.mark.parametrize("field", FIELD_SCHEMA)
def test_field_round_trip(audio_file, extension, field):
    path = audio_file(extension)
    value = FIELD_VALUES[field]

    assert update_file_metadata(path, field, value) is True
    metadata = extract_metadata(path)

    assert metadata is not None
    assert metadata[field] == value, (extension, field)


@pytest.mark.parametrize("extension", SUPPORTED_EXTENSIONS)
def test_fields_coexist_on_one_file(audio_file, extension):
    path = audio_file(extension)

    for field, value in FIELD_VALUES.items():
        assert update_file_metadata(path, field, value) is True

    metadata = extract_metadata(path)

    assert metadata is not None
    for field, value in FIELD_VALUES.items():
        assert metadata[field] == value, (extension, field)


@pytest.mark.parametrize("extension", SUPPORTED_EXTENSIONS)
def test_comment_description_and_custom_fields_are_distinct(
    audio_file, extension
):
    path = audio_file(extension)

    assert update_file_metadata(path, "comment", "The comment")
    assert update_file_metadata(path, "description", "The description")
    assert update_file_metadata(path, "mood", "Calm")

    metadata = extract_metadata(path)

    assert metadata["comment"] == "The comment"
    assert metadata["description"] == "The description"
    assert {"name": "mood", "value": "Calm"} in metadata["customFields"]


@pytest.mark.parametrize("extension", SUPPORTED_EXTENSIONS)
def test_delete_field_clears_only_that_field(audio_file, extension):
    path = audio_file(extension)
    assert update_file_metadata(path, "title", "Keep me")
    assert update_file_metadata(path, "album", "Delete me")

    assert delete_metadata_field(path, "album") is True
    metadata = extract_metadata(path)

    assert metadata["title"] == "Keep me"
    assert metadata["album"] == ""


@pytest.mark.parametrize("extension", SUPPORTED_EXTENSIONS)
def test_delete_custom_field(audio_file, extension):
    path = audio_file(extension)
    assert update_file_metadata(path, "mood", "Calm")

    assert delete_metadata_field(path, "mood") is True
    metadata = extract_metadata(path)

    # The fixtures carry encoder tags (for example ©too), which are exposed as
    # custom fields too; only the user field must be gone.
    assert all(
        custom["name"].casefold() != "mood"
        for custom in metadata["customFields"]
    )


@pytest.mark.parametrize("extension", SUPPORTED_EXTENSIONS)
def test_deleting_the_last_field_removes_the_tag(audio_file, extension):
    path = audio_file(extension)
    # Start from a clean file; the fixtures carry encoder tags.
    audio = File(path, easy=False)
    audio.delete()
    audio.save()

    assert update_file_metadata(path, "title", "Only field") is True
    assert delete_metadata_field(path, "title") is True

    audio = File(path, easy=False)
    assert not (audio.tags or {})
    assert extract_metadata(path)["title"] == ""


@pytest.mark.parametrize("extension", SUPPORTED_EXTENSIONS)
def test_unicode_values_round_trip(audio_file, extension):
    value = "Beyoncé – 日本語 🎵"
    path = audio_file(extension)

    assert update_file_metadata(path, "title", value) is True

    assert extract_metadata(path)["title"] == value


@pytest.mark.parametrize(
    "extension",
    [".mp3", ".flac", ".ogg", ".m4a"],
)
def test_multi_value_tags_are_joined(audio_file, extension):
    path = audio_file(extension)
    audio = File(path, easy=False)

    if extension == ".mp3":
        if audio.tags is None:
            audio.add_tags()
        audio.tags.add(TPE1(encoding=Encoding.UTF8, text=["One", "Two"]))
    elif extension == ".flac":
        audio["ARTIST"] = ["One", "Two"]
    elif extension == ".ogg":
        audio["artist"] = ["One", "Two"]
    else:
        if audio.tags is None:
            audio.add_tags()
        audio["\xa9ART"] = ["One", "Two"]

    audio.save()

    assert extract_metadata(path)["artist"] == "One; Two"


@pytest.mark.parametrize("extension", SUPPORTED_EXTENSIONS)
def test_cover_art_round_trip_and_delete(audio_file, extension):
    path = audio_file(extension)
    image = COVER_BYTES["image/jpeg"]

    assert update_file_picture(path, image, "image/jpeg") is True

    metadata = extract_metadata(path)
    assert metadata["picture"].startswith("data:image/jpeg;base64,")
    assert metadata["picture"].split(",", 1)[1]

    metadata_without_picture = extract_metadata(path, include_picture=False)
    assert metadata_without_picture["hasPicture"] is True
    assert "picture" not in metadata_without_picture

    assert delete_cover_art(path) is True
    metadata = extract_metadata(path)
    assert "picture" not in metadata
    assert "hasPicture" not in metadata


@pytest.mark.parametrize(
    "extension",
    [
        extension
        for family, extensions in BACKEND_EXTENSIONS.items()
        if family != "mp4"
        for extension in extensions
    ],
)
@pytest.mark.parametrize("mime", sorted(COVER_BYTES))
def test_cover_mime_is_detected_from_the_bytes(audio_file, extension, mime):
    path = audio_file(extension)
    image = COVER_BYTES[mime]

    # The client MIME is deliberately wrong; the magic bytes must win.
    assert update_file_picture(path, image, "image/jpeg") is True

    metadata = extract_metadata(path)
    assert metadata["picture"].startswith(f"data:{mime};base64,")


@pytest.mark.parametrize("extension", BACKEND_EXTENSIONS["mp4"])
def test_mp4_cover_round_trips_png(audio_file, extension):
    path = audio_file(extension)
    image = COVER_BYTES["image/png"]

    assert update_file_picture(path, image, "image/png") is True

    metadata = extract_metadata(path)
    assert metadata["picture"].startswith("data:image/png;base64,")


def _picture(kind, data):
    picture = Picture()
    picture.type = kind
    picture.mime = "image/jpeg"
    picture.data = data
    return picture


def test_flac_prefers_the_front_cover(audio_file):
    path = audio_file(".flac")
    audio = File(path)
    audio.add_picture(_picture(4, b"back cover"))
    audio.add_picture(_picture(3, b"front cover"))
    audio.save()

    metadata = extract_metadata(path)

    assert metadata["picture"] == (
        "data:image/jpeg;base64,"
        + base64.b64encode(b"front cover").decode("ascii")
    )


def test_flac_falls_back_to_the_first_picture_with_data(audio_file):
    path = audio_file(".flac")
    audio = File(path)
    audio.add_picture(_picture(3, b""))
    audio.add_picture(_picture(4, b"back cover"))
    audio.save()

    metadata = extract_metadata(path)

    assert metadata["picture"] == (
        "data:image/jpeg;base64,"
        + base64.b64encode(b"back cover").decode("ascii")
    )


def _encoded_picture(data):
    return base64.b64encode(_picture(3, data).write()).decode("ascii")


@pytest.mark.parametrize(
    "value",
    [
        "not base64!",
        base64.b64encode(b"not a picture block").decode("ascii"),
        _encoded_picture(b""),
    ],
)
def test_vorbis_ignores_unreadable_picture_comments(audio_file, value):
    path = audio_file(".ogg")
    audio = File(path)
    audio["METADATA_BLOCK_PICTURE"] = value
    audio.save()

    metadata = extract_metadata(path)

    assert "picture" not in metadata
    assert "hasPicture" not in metadata


def test_vorbis_skips_a_bad_picture_and_keeps_the_next_one(audio_file):
    path = audio_file(".ogg")
    audio = File(path)
    audio["METADATA_BLOCK_PICTURE"] = [
        "not base64!",
        _encoded_picture(b""),
        _encoded_picture(b"real cover"),
    ]
    audio.save()

    metadata = extract_metadata(path)

    assert metadata["picture"] == (
        "data:image/jpeg;base64,"
        + base64.b64encode(b"real cover").decode("ascii")
    )


def test_synced_lyrics_are_only_stored_as_sylt_for_id3(audio_file):
    """The ID3 backend converts LRC to SYLT; the others keep the text."""
    lrc = "[0:12.34] Short minutes\n[00:12.345] Three decimals"

    id3_file = audio_file(".mp3")
    assert update_file_metadata(id3_file, "lyrics", lrc)
    # LRC is normalised to centiseconds when read back from SYLT.
    assert extract_metadata(id3_file)["lyrics"] == (
        "[00:12.34] Short minutes\n[00:12.34] Three decimals"
    )

    vorbis_file = audio_file(".ogg")
    assert update_file_metadata(vorbis_file, "lyrics", lrc)
    assert extract_metadata(vorbis_file)["lyrics"] == lrc


def test_mpeg_frame_sylt_timestamps_are_read_as_milliseconds(audio_file):
    """SYLT format=1 timestamps are MPEG frames, not sample offsets."""
    path = audio_file(".mp3")
    audio = File(path)
    if audio.tags is None:
        audio.add_tags()
    audio.tags.add(SYLT(
        encoding=Encoding.UTF8,
        lang="eng",
        format=1,
        type=1,
        desc="",
        text=[("First", 10), ("Second", 25)],
    ))
    audio.save()

    # The fixture is MPEG 2.5 layer III at 8 kHz: 576 samples per frame.
    assert extract_metadata(path)["lyrics"] == (
        "[00:00.72] First\n[00:01.80] Second"
    )
