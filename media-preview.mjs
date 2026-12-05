import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { byteRange, rangeHeaders } from "./media-range.mjs";

const run = promisify(execFile);
const processError = (status, message) =>
  Object.assign(new Error(message), { status });

async function transform(bytes, video, { start, args, cwd, timeout, maxBuffer }) {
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
    const { stdout } = await run(process.env.PCK_FFMPEG_PATH || "ffmpeg", [
      "-nostdin", "-v", "error", "-filter_threads", "1", "-protocol_whitelist", "http,tcp",
      ...(start ? ["-ss", String(start)] : []),
      ...(video ? ["-f", "mov", "-enable_drefs", "0"] : ["-f", "image2pipe"]),
      "-i", `http://127.0.0.1:${input.address().port}${path}`,
      "-map", "0:v:0", "-an", "-map_metadata", "-1",
      ...args, "-abort_on", "empty_output_stream", "pipe:1",
    ], { cwd, encoding: "buffer", timeout, maxBuffer, windowsHide: true });
    if (!stdout.length) throw processError(422, "Tệp không có khung hình xem trước.");
    return stdout;
  } finally {
    input.close();
    input.closeAllConnections();
  }
}

const mediaJobs = new Map();
const mediaWorkers = [Promise.resolve(), Promise.resolve()];
let nextWorker = 0;

export function queueMediaJob(key, work) {
  const pending = mediaJobs.get(key);
  if (pending) return pending;
  if (mediaJobs.size >= 24) throw processError(503, "Đang xử lý bản xem trước. Hãy thử lại.");
  const worker = nextWorker;
  nextWorker = (worker + 1) % mediaWorkers.length;
  const job = mediaWorkers[worker].then(work).finally(() => mediaJobs.delete(key));
  mediaJobs.set(key, job);
  mediaWorkers[worker] = job.catch(() => {});
  return job;
}

export function makeThumbnail(key, load, video) {
  return queueMediaJob("thumbnail:" + key, async () => {
    const bytes = await load();
    return transform(bytes, video, {
      timeout: 10000, maxBuffer: 1024 * 1024,
      args: ["-frames:v", "1",
        "-vf", "scale='min(360,iw)':'min(240,ih)':force_original_aspect_ratio=decrease,setsar=1",
        "-c:v", "mjpeg", "-q:v", "5", "-f", "image2pipe"],
    });
  });
}

export async function imageFingerprint(bytes) {
  let pixels;
  try {
    pixels = await transform(bytes, false, {
      timeout: 10000, maxBuffer: 1024,
      args: ["-frames:v", "1", "-vf", "scale=9:9:flags=area,format=gray",
        "-c:v", "rawvideo", "-threads", "1", "-f", "rawvideo"],
    });
  } catch (error) {
    if (error.code === "ENOENT") throw processError(503, "Service Content cần FFmpeg để kiểm tra ảnh.");
    throw processError(422, "Không đọc được ảnh để kiểm tra trùng.");
  }
  let hash = "";
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const pixel = row * 9 + col;
      hash += pixels[pixel] > pixels[pixel + 1] ? "1" : "0";
      hash += pixels[pixel] > pixels[pixel + 9] ? "1" : "0";
    }
  }
  return hash;
}

export const previewKeyPrefix = (premium) => premium ? "neon/preview-v4-premium/" : "neon/preview-v2-public/";

export async function makePreview(bytes, video, start, premium) {
  const windows = process.platform === "win32";
  const cwd = process.env.PCK_PREVIEW_FONT_DIR ||
    (windows ? (process.env.SystemRoot || "C:\\Windows") + "\\Fonts" : "/usr/share/fonts/truetype/dejavu");
  const font = process.env.PCK_PREVIEW_FONT_FILE || (windows ? "arial.ttf" : "DejaVuSans.ttf");
  if (premium && !/^[\w.-]+$/.test(font)) throw processError(503, "Tên phông chữ tạo bản xem trước không hợp lệ.");
  const size = video ? 480 : 640;
  const scale = `scale='max(2,min(${size},iw))':'max(2,min(${size},ih))':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1`;
  const filters = [scale];
  if (premium) {
    const rows = [
      { y: 0.18, columns: [0.16, 0.50, 0.84] },
      { y: 0.39, columns: [0.33, 0.67] },
      { y: 0.61, columns: [0.16, 0.50, 0.84] },
      { y: 0.82, columns: [0.33, 0.67] },
    ];
    for (const { y, columns } of rows) {
      for (const x of columns) {
        filters.push(
          `drawtext=fontfile=${font}:text='PCK':fontsize='max(2,min(w,h)/13)':` +
          `fontcolor=white@0.42:borderw=1:bordercolor=black@0.28:x=w*${x}-tw/2:y=h*${y}-th/2`,
        );
      }
    }
  }
  try {
    return await transform(bytes, video, {
      start, cwd: premium ? cwd : undefined, timeout: 20000, maxBuffer: 10 * 1024 * 1024,
      args: ["-vf", filters.join(","), ...(video
        ? ["-t", "10", "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-threads", "2",
          "-movflags", "+frag_keyframe+empty_moov+default_base_moof", "-f", "mp4"]
        : ["-frames:v", "1", "-c:v", "mjpeg", "-q:v", "5", "-f", "image2pipe"])],
    });
  } catch (error) {
    if (error.code === "ENOENT" || /drawtext|libx264|font/i.test(error.stderr || ""))
      throw processError(503, "Service Content cần FFmpeg có drawtext và libx264, cùng phông chữ để tạo bản xem trước.");
    throw processError(422, video
      ? "Không tạo được video xem trước. Chọn giây bắt đầu nằm trong video và thử lại."
      : "Không tạo được ảnh xem trước từ tệp này.");
  }
}
