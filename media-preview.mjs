import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { byteRange, rangeHeaders } from "./media-range.mjs";

const run = promisify(execFile);
const processError = (status, message) =>
  Object.assign(new Error(message), { status });

const previewFrameRate = 24;
const previewPrefix = "neon/preview-v3/";
export const isCurrentPreview = (key) => key?.startsWith(previewPrefix);
export const createPreviewKey = (video) =>
  previewPrefix + randomUUID() + (video ? ".mp4" : ".jpg");

async function transform(bytes, video, { start = 0, limitPreview, args, cwd, timeout, maxBuffer, maxPixels }) {
  // FFmpeg must be able to seek even if the MP4 index is at the end of the file.
  const path = "/" + randomUUID();
  const input = createServer((req, res) => {
    if (req.method !== "GET" || req.url !== path) return res.writeHead(404).end();
    const range = byteRange(req.headers.range, bytes.length);
    res.writeHead(range?.status ?? 416, {
      "Accept-Ranges": "bytes", ...rangeHeaders(range, bytes.length),
    }).end(range ? bytes.subarray(range.first, range.first + range.length) : undefined);
  });
  input.listen(0, "127.0.0.1");
  try {
    await once(input, "listening");
    const url = `http://127.0.0.1:${input.address().port}${path}`;
    const ffmpeg = process.env.PCK_FFMPEG_PATH || "ffmpeg";
    let frameLimit = [];
    if (limitPreview) {
      const probeName = basename(ffmpeg).toLowerCase().endsWith(".exe") ? "ffprobe.exe" : "ffprobe";
      const ffprobe = process.env.PCK_FFPROBE_PATH ||
        (dirname(ffmpeg) === "." ? probeName : join(dirname(ffmpeg), probeName));
      const { stdout } = await run(ffprobe, [
        "-v", "error", "-protocol_whitelist", "http,tcp", "-f", "mov", "-enable_drefs", "0",
        "-select_streams", "v:0", "-show_entries", "stream=duration,nb_frames", "-of", "json", url,
      ], { timeout: 10000, maxBuffer: 64 * 1024, windowsHide: true });
      const track = JSON.parse(stdout).streams?.[0];
      const duration = Number(track?.duration);
      const frames = Math.floor(Math.min(10, duration / 2, duration - start) * previewFrameRate);
      if (!Number.isFinite(frames) || frames < 1 || Number(track?.nb_frames) === 1)
        throw processError(422, "Video quá ngắn hoặc mốc bắt đầu không còn đủ thời lượng để tạo preview.");
      frameLimit = ["-r", String(previewFrameRate), "-frames:v", String(frames)];
    }
    const { stdout } = await run(ffmpeg, [
      "-nostdin", "-v", "error", "-protocol_whitelist", "http,tcp",
      ...(start ? ["-ss", String(start)] : []),
      ...(video ? ["-f", "mov", "-enable_drefs", "0"] : ["-f", "image2pipe"]),
      ...(maxPixels ? ["-max_pixels", String(maxPixels)] : []),
      "-i", url,
      "-map", "0:v:0", "-an", "-map_metadata", "-1",
      ...frameLimit, ...args, "-abort_on", "empty_output_stream", "pipe:1",
    ], { cwd, encoding: "buffer", timeout, maxBuffer, windowsHide: true });
    if (!stdout.length) throw processError(422, "Tệp không có khung hình xem trước.");
    return stdout;
  } finally {
    input.close();
    input.closeAllConnections();
  }
}

export async function fingerprintPixels(bytes) {
  try {
    const pixels = await transform(bytes, false, {
      maxPixels: 64_000_000, timeout: 8000, maxBuffer: 4096,
      args: ["-frames:v", "1", "-vf", "scale=32:32:flags=area,format=gray",
        "-c:v", "rawvideo", "-threads:v", "1", "-f", "rawvideo"],
    });
    if (pixels.length === 1024) return pixels;
  } catch (error) {
    if (error.code === "ENOENT")
      throw processError(503, "Service Content cần FFmpeg để kiểm tra ảnh trùng.");
    if (error.killed || error.code === "EACCES")
      throw processError(503, "Tạm thời không thể kiểm tra ảnh trùng. Hãy thử lại.");
  }
  throw processError(422, "Không đọc được ảnh để kiểm tra trùng lặp. Hãy thay ảnh và thử lại.");
}

const thumbnailJobs = new Map();
const thumbnailWorkers = [Promise.resolve(), Promise.resolve()];
let nextThumbnailWorker = 0;

export function makeThumbnail(key, load, video) {
  const pending = thumbnailJobs.get(key);
  if (pending) return pending;
  if (thumbnailJobs.size >= 24) throw processError(503, "Đang tạo ảnh thu nhỏ. Hãy thử lại.");
  const worker = nextThumbnailWorker;
  nextThumbnailWorker = (worker + 1) % thumbnailWorkers.length;
  const job = thumbnailWorkers[worker].then(async () => {
    const bytes = await load();
    return transform(bytes, video, {
      timeout: 10000, maxBuffer: 1024 * 1024,
      args: ["-frames:v", "1",
        "-vf", "scale='min(360,iw)':'min(240,ih)':force_original_aspect_ratio=decrease,setsar=1",
        "-c:v", "mjpeg", "-q:v", "5", "-f", "image2pipe"],
    });
  }).finally(() => thumbnailJobs.delete(key));
  thumbnailJobs.set(key, job);
  thumbnailWorkers[worker] = job.catch(() => {});
  return job;
}

export async function makePreview(bytes, video, start) {
  const windows = process.platform === "win32";
  const cwd = process.env.PCK_PREVIEW_FONT_DIR ||
    (windows ? (process.env.SystemRoot || "C:\\Windows") + "\\Fonts" : "/usr/share/fonts/truetype/dejavu");
  const font = process.env.PCK_PREVIEW_FONT_FILE || (windows ? "arial.ttf" : "DejaVuSans.ttf");
  if (!/^[\w.-]+$/.test(font)) throw processError(503, "Tên phông chữ tạo bản xem trước không hợp lệ.");
  const size = video ? 480 : 640;
  const scale = `scale='min(${size},iw)':'min(${size},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1`;
  const rows = [[0.18, [0.16, 0.50, 0.84]], [0.39, [0.33, 0.67]],
    [0.61, [0.16, 0.50, 0.84]], [0.82, [0.33, 0.67]]];
  const watermarks = rows.flatMap(([y, columns]) => columns.map(x =>
    `drawtext=fontfile=${font}:text=PCK:fontsize='max(2,min(w,h)/13)':` +
    `fontcolor=white@0.42:borderw=1:bordercolor=black@0.28:x=w*${x}-tw/2:y=h*${y}-th/2`,
  ));
  const filter = [scale, ...watermarks].join(",");
  try {
    return await transform(bytes, video, {
      start, limitPreview: video, cwd, timeout: 20000, maxBuffer: 10 * 1024 * 1024,
      args: ["-vf", filter, ...(video
        ? ["-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p",
          "-movflags", "+frag_keyframe+empty_moov+default_base_moof", "-f", "mp4"]
        : ["-frames:v", "1", "-c:v", "mjpeg", "-q:v", "5", "-f", "image2pipe"])],
    });
  } catch (error) {
    if (error.status) throw error;
    if (error.code === "ENOENT" || /drawtext|libx264|font/i.test(error.stderr || ""))
      throw processError(503, "Service Content cần FFprobe, FFmpeg có drawtext và libx264, cùng phông chữ để tạo bản xem trước.");
    throw processError(422, video
      ? "Không tạo được video xem trước. Chọn giây bắt đầu nằm trong video và thử lại."
      : "Không tạo được ảnh xem trước từ tệp này.");
  }
}
