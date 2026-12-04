"""Audio tokens and range-capable streaming for the native player."""

from pathlib import Path


def _relative(path, music_root):
    return Path(path).relative_to(music_root).as_posix()


def _audio_token(client, auth_headers, song, music_root):
    response = client.post(
        "/api/audio-token",
        headers=auth_headers,
        json={"path": _relative(song, music_root)},
    )
    assert response.status_code == 200, response.data
    return response.get_json()["token"]


def test_audio_token_is_unique_per_mint(client, auth_headers, audio_file, music_root):
    # The browser treats the URL as the identity of the media resource. Two
    # mints within one second used to encode identically, so a seek restart was
    # handed the URL of the request it had just aborted and never attached a
    # new source.
    song = audio_file(".mp3")
    relative = _relative(song, music_root)

    tokens = [
        client.post(
            "/api/audio-token", headers=auth_headers, json={"path": relative}
        ).get_json()["token"]
        for _ in range(3)
    ]

    assert len(set(tokens)) == len(tokens)


def test_audio_token_requires_auth(client, audio_file, music_root):
    song = audio_file(".mp3")

    response = client.post(
        "/api/audio-token",
        json={"path": _relative(song, music_root)},
    )

    assert response.status_code == 401


def test_audio_token_rejects_missing_path(client, auth_headers):
    response = client.post("/api/audio-token", headers=auth_headers, json={})

    assert response.status_code == 400
    assert response.get_json()["error"] == "Missing path parameter"


def test_audio_token_rejects_non_audio(client, auth_headers, test_dir, music_root):
    notes = test_dir / "notes.txt"
    notes.write_bytes(b"text")

    response = client.post(
        "/api/audio-token",
        headers=auth_headers,
        json={"path": _relative(notes, music_root)},
    )

    assert response.status_code == 400
    assert response.get_json()["error"] == "Not an audio file"


def test_audio_token_rejects_missing_file(client, auth_headers, test_dir, music_root):
    response = client.post(
        "/api/audio-token",
        headers=auth_headers,
        json={"path": _relative(test_dir / "missing.mp3", music_root)},
    )

    assert response.status_code == 404
    assert response.get_json()["error"] == "File not found"


def test_audio_token_rejects_paths_outside_the_library(client, auth_headers):
    response = client.post(
        "/api/audio-token",
        headers=auth_headers,
        json={"path": "../outside.mp3"},
    )

    assert response.status_code == 403


def test_audio_token_returns_a_scoped_token(
    client, auth_headers, audio_file, music_root, tags_module
):
    song = audio_file(".mp3")

    response = client.post(
        "/api/audio-token",
        headers=auth_headers,
        json={"path": _relative(song, music_root)},
    )

    assert response.status_code == 200
    payload = response.get_json()
    assert payload["token"]
    assert payload["expires_in"] == tags_module.AUDIO_TOKEN_EXPIRE_SECONDS


def test_stream_serves_the_full_file_with_range_support(
    client, auth_headers, audio_file, music_root
):
    song = audio_file(".mp3")
    data = song.read_bytes()
    token = _audio_token(client, auth_headers, song, music_root)

    response = client.get("/api/audio/stream", query_string={"token": token})

    assert response.status_code == 200
    assert response.headers["Accept-Ranges"] == "bytes"
    assert response.data == data


def test_stream_serves_a_partial_range(
    client, auth_headers, audio_file, music_root
):
    song = audio_file(".mp3")
    data = song.read_bytes()
    token = _audio_token(client, auth_headers, song, music_root)

    response = client.get(
        "/api/audio/stream",
        query_string={"token": token},
        headers={"Range": "bytes=0-9"},
    )

    assert response.status_code == 206
    assert response.headers["Accept-Ranges"] == "bytes"
    assert response.headers["Content-Range"] == f"bytes 0-9/{len(data)}"
    assert response.data == data[:10]


def test_stream_rejects_a_range_past_the_end(
    client, auth_headers, audio_file, music_root
):
    song = audio_file(".mp3")
    size = song.stat().st_size
    token = _audio_token(client, auth_headers, song, music_root)

    response = client.get(
        "/api/audio/stream",
        query_string={"token": token},
        headers={"Range": f"bytes={size}-"},
    )

    assert response.status_code == 416


def test_stream_returns_200_when_an_if_range_validator_mismatches(
    client, auth_headers, audio_file, music_root
):
    song = audio_file(".mp3")
    data = song.read_bytes()
    token = _audio_token(client, auth_headers, song, music_root)

    # Browsers follow a range only while the validator they saw still matches.
    # When it does not (the file was rewritten, or the client only has ETags),
    # the server must answer with the whole file instead of a wrong 206.
    response = client.get(
        "/api/audio/stream",
        query_string={"token": token},
        headers={"Range": "bytes=0-", "If-Range": '"stale-etag"'},
    )

    assert response.status_code == 200
    assert "Content-Range" not in response.headers
    assert response.headers["Content-Length"] == str(len(data))
    assert response.data == data


def test_stream_serves_a_range_when_if_none_match_matches(
    client, auth_headers, audio_file, music_root
):
    song = audio_file(".mp3")
    data = song.read_bytes()
    token = _audio_token(client, auth_headers, song, music_root)

    # Chromium caches the ETag per file, not per token URL, so the next stream
    # of the same file carries it in `If-None-Match`. That validator matches,
    # and the requested range must still be served. Rewriting the 206 into a
    # full response read a private range-wrapper attribute and answered 500
    # (B-54), which stalled playback.
    first = client.get("/api/audio/stream", query_string={"token": token})
    etag = first.headers["ETag"]

    response = client.get(
        "/api/audio/stream",
        query_string={"token": token},
        headers={"Range": "bytes=10-19", "If-None-Match": etag},
    )

    assert response.status_code == 206
    assert response.headers["Content-Range"] == f"bytes 10-19/{len(data)}"
    assert response.data == data[10:20]


def test_stream_serves_a_range_when_if_modified_since_matches(
    client, auth_headers, audio_file, music_root
):
    song = audio_file(".mp3")
    data = song.read_bytes()
    token = _audio_token(client, auth_headers, song, music_root)

    # The same bug through the date validator: a matching `If-Modified-Since`
    # is not a stale range and must not replace the 206 with a full response.
    first = client.get("/api/audio/stream", query_string={"token": token})
    last_modified = first.headers["Last-Modified"]

    response = client.get(
        "/api/audio/stream",
        query_string={"token": token},
        headers={"Range": "bytes=0-9", "If-Modified-Since": last_modified},
    )

    assert response.status_code == 206
    assert response.headers["Content-Range"] == f"bytes 0-9/{len(data)}"
    assert response.data == data[:10]


def test_stream_supports_head_requests(client, auth_headers, audio_file, music_root):
    song = audio_file(".mp3")
    size = song.stat().st_size
    token = _audio_token(client, auth_headers, song, music_root)

    response = client.head("/api/audio/stream", query_string={"token": token})

    assert response.status_code == 200
    assert response.headers["Content-Length"] == str(size)
    assert response.data == b""


def test_stream_requires_a_token(client):
    response = client.get("/api/audio/stream")

    assert response.status_code == 401
    assert response.get_json()["error"] == "Token is missing"


def test_stream_rejects_a_tampered_token(client, auth_headers, audio_file, music_root):
    song = audio_file(".mp3")
    token = _audio_token(client, auth_headers, song, music_root)

    response = client.get(
        "/api/audio/stream", query_string={"token": f"{token}tampered"}
    )

    assert response.status_code == 401
    assert response.get_json()["error"] == "Token is invalid"


def test_stream_rejects_a_session_token(
    client, auth_headers, audio_file, music_root
):
    song = audio_file(".mp3")
    session_token = auth_headers["Authorization"].split(" ", 1)[1]

    response = client.get(
        "/api/audio/stream", query_string={"token": session_token}
    )

    assert response.status_code == 401
    assert response.get_json()["error"] == "Token is invalid"


def test_audio_token_cannot_authenticate_api_requests(
    client, auth_headers, audio_file, music_root
):
    song = audio_file(".mp3")
    token = _audio_token(client, auth_headers, song, music_root)

    response = client.get(
        "/api/files", headers={"Authorization": f"Bearer {token}"}
    )

    assert response.status_code == 401


def test_stream_rejects_a_download_token(
    client, auth_headers, audio_file, music_root
):
    song = audio_file(".mp3")
    response = client.post(
        "/api/download-token",
        headers=auth_headers,
        json={"path": _relative(song, music_root)},
    )
    assert response.status_code == 200, response.data
    download_token = response.get_json()["token"]

    response = client.get(
        "/api/audio/stream", query_string={"token": download_token}
    )

    assert response.status_code == 401
    assert response.get_json()["error"] == "Token is invalid"


def test_stream_rejects_an_expired_token(
    client, auth_headers, audio_file, music_root, tags_module, monkeypatch
):
    song = audio_file(".mp3")
    monkeypatch.setattr(tags_module, "AUDIO_TOKEN_EXPIRE_SECONDS", -1)
    token = _audio_token(client, auth_headers, song, music_root)

    response = client.get("/api/audio/stream", query_string={"token": token})

    assert response.status_code == 401
    assert response.get_json()["error"] == "Audio link has expired"


def test_stream_uses_the_path_from_the_token(
    client, auth_headers, audio_file, music_root
):
    first = audio_file(".mp3", name="first.mp3")
    second = audio_file(".mp3", name="second.mp3")
    second.write_bytes(b"different audio bytes")
    token = _audio_token(client, auth_headers, first, music_root)

    response = client.get(
        "/api/audio/stream",
        query_string={
            "token": token,
            "path": _relative(second, music_root),
        },
    )

    assert response.status_code == 200
    assert response.data == first.read_bytes()


def test_stream_returns_404_if_the_file_was_removed_after_minting(
    client, auth_headers, audio_file, music_root
):
    song = audio_file(".mp3")
    token = _audio_token(client, auth_headers, song, music_root)
    song.unlink()

    response = client.get("/api/audio/stream", query_string={"token": token})

    assert response.status_code == 404
    assert response.get_json()["error"] == "File not found"
