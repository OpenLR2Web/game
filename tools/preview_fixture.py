"""Synthetic, silent chart used only by the private native preview smoke test."""

PREVIEW_STRESS_PATH = "LR2files/BMS/Smoke/000-PreviewStress.bms"
PREVIEW_STRESS_TITLE = "000 PreviewStress"
PREVIEW_MALFORMED_PATH = "LR2files/BMS/Smoke/001-PreviewMalformed.bms"


def build_preview_stress_chart(measures=120, objects_per_measure=64):
    note_data = "01" * objects_per_measure
    lines = [
        "#PLAYER 1",
        f"#TITLE {PREVIEW_STRESS_TITLE}",
        "#BPM 120",
        "#PLAYLEVEL 1",
        "#RANK 2",
        "#TOTAL 100",
    ]
    for measure in range(measures):
        for channel in range(11, 17):
            lines.append(f"#{measure:03d}{channel:02d}:{note_data}")
    return PREVIEW_STRESS_PATH, "\n".join(lines) + "\n", measures * 6 * objects_per_measure


def find_indexed_preview_chart(rows):
    for row in rows:
        title, path = row[0], row[1]
        if title == PREVIEW_STRESS_TITLE and path == PREVIEW_STRESS_PATH:
            return row
    return None


def build_malformed_preview_chart():
    """Small silent malformed fixture for native parser resilience checks."""
    title = "001 PreviewMalformed"
    lines = [
        "#PLAYER 1",
        f"#TITLE {title}",
        "#BPM not-a-number",
        "#PLAYLEVEL 1",
        "#00011:0Z",  # invalid object token and odd channel payload
        "#00012:01",
    ]
    return PREVIEW_MALFORMED_PATH, "\n".join(lines) + "\n", title
