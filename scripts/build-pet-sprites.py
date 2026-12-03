"""用 FFmpeg 从透明 VP9 原片生成 Safari 播放器使用的 WebP 图集。"""
import math
from pathlib import Path
import subprocess

video_dir = Path(__file__).resolve().parents[1] / "dsh-closure" / "assets" / "video"
output_dir = video_dir / "sprites"
output_dir.mkdir(exist_ok=True)

for source in sorted(video_dir.glob("*.webm")):
    if source.stem in {"idle", "think_idle", "sad_idle"}:
        subprocess.run([
            "ffmpeg", "-nostdin", "-v", "error", "-y", "-c:v", "libvpx-vp9", "-i", str(source),
            "-vf", "scale=300:252,format=rgba", "-c:v", "libwebp_anim", "-quality", "78",
            "-loop", "0", str(output_dir / (source.stem + ".loop.webp")),
        ], check=True)
        continue
    count = int(subprocess.check_output([
        "ffprobe", "-v", "error", "-select_streams", "v:0", "-count_packets",
        "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", str(source),
    ], text=True))
    columns = math.ceil(math.sqrt(count))
    rows = math.ceil(count / columns)
    # libvpx-vp9 会解码 WebM 的透明通道。
    subprocess.run([
        "ffmpeg", "-nostdin", "-v", "error", "-y", "-c:v", "libvpx-vp9", "-i", str(source),
        "-vf", f"scale=300:252,format=rgba,tile={columns}x{rows}:color=black@0",
        "-frames:v", "1", "-c:v", "libwebp", "-quality", "78", "-compression_level", "4",
        str(output_dir / (source.stem + ".webp")),
    ], check=True)
