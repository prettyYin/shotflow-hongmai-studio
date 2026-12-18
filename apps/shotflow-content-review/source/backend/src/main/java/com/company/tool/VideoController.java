package com.company.tool;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;
import java.nio.file.*;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.*;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;

@RestController
public class VideoController {
    private static final long MAX_BYTES = 200L * 1024 * 1024;
    private static final double MAX_SECONDS = 60.0;
    private static final Pattern SHOWINFO_TIME = Pattern.compile("pts_time:([0-9.]+)");
    private final ObjectMapper mapper;
    private final Path ffmpegBin = configuredBin();

    private static Path configuredBin() {
        String value = System.getenv("SHOTFLOW_FFMPEG");
        if (value != null && !value.isBlank()) return Path.of(value).toAbsolutePath().normalize().getParent();
        return Path.of(".local", "tools", "ffmpeg", "package", "ffmpeg-9.1-essentials_build", "bin").toAbsolutePath().normalize();
    }

    public VideoController(ObjectMapper mapper) { this.mapper = mapper; }

    @GetMapping("/api/video/environment")
    public Map<String, Object> environment() {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("offlineRuntime", true);
        out.put("components", List.of(checkBinary("ffmpeg.exe"), checkBinary("ffprobe.exe")));
        return out;
    }

    @PostMapping("/api/video/analyze")
    public Map<String, Object> analyze(@RequestParam("file") MultipartFile upload,
                                       @RequestParam(defaultValue = "2") double fps) throws Exception {
        long started = System.nanoTime();
        if (fps < 0.5 || fps > 4.0) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "抽帧频率需在每秒 0.5 至 4 帧之间。");
        if (upload.isEmpty()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "请选择 MP4 文件。");
        if (upload.getSize() > MAX_BYTES) throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, "文件超过 200MB 限制。");
        String original = Optional.ofNullable(upload.getOriginalFilename()).orElse("");
        if (!original.toLowerCase(Locale.ROOT).endsWith(".mp4")) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "目前只支持 MP4 文件。");
        requireBinary("ffmpeg.exe");
        requireBinary("ffprobe.exe");

        Path temp = Files.createTempDirectory("local-video-precheck-");
        try {
            Path video = temp.resolve("input.mp4");
            upload.transferTo(video);
            JsonNode probe = readProbe(video);
            double duration = probe.path("format").path("duration").asDouble(-1);
            int width = -1, height = -1;
            for (JsonNode stream : probe.path("streams")) {
                if ("video".equals(stream.path("codec_type").asText())) {
                    width = stream.path("width").asInt(-1); height = stream.path("height").asInt(-1); break;
                }
            }
            if (duration <= 0) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "无法读取视频时长，请确认文件完整且为有效 MP4。");
            if (duration > MAX_SECONDS) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "视频超过 60 秒限制，已停止处理。");
            if (width <= 0 || height <= 0) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "无法读取视频尺寸，请人工检查文件。");
            if (width > 1080 || height > 1920) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "分辨率超过 1080×1920，请先压缩后再上传。");

            Path framesDir = Files.createDirectory(temp.resolve("frames"));
            String rate = String.format(Locale.ROOT, "%.3f", fps);
            String select = "select='isnan(prev_selected_t)+gte(t-prev_selected_t,1/" + rate + ")+gt(scene,0.35)',mpdecimate,showinfo";
            String pattern = framesDir.resolve("frame-%04d.jpg").toString();
            String log = run(List.of(ffmpegBin.resolve("ffmpeg.exe").toString(), "-hide_banner", "-i", video.toString(), "-vf", select, "-fps_mode", "vfr", "-q:v", "4", "-y", pattern), Duration.ofMinutes(3));
            List<Double> timestamps = new ArrayList<>();
            Matcher matcher = SHOWINFO_TIME.matcher(log);
            while (matcher.find()) try { timestamps.add(Double.parseDouble(matcher.group(1))); } catch (NumberFormatException ignored) { }
            List<Path> images;
            try (Stream<Path> paths = Files.list(framesDir)) { images = paths.filter(p -> p.getFileName().toString().endsWith(".jpg")).sorted().toList(); }
            List<Map<String, Object>> frames = new ArrayList<>();
            for (int i = 0; i < images.size(); i++) {
                Path image = images.get(i);
                double time = i < timestamps.size() ? timestamps.get(i) : Math.min(duration, i / fps);
                double nearest = Math.round(time * fps) / fps;
                boolean scheduled = Math.abs(time - nearest) <= 0.035;
                Map<String, Object> frame = new LinkedHashMap<>();
                frame.put("timestampMs", Math.max(0, Math.round(time * 1000)));
                frame.put("reason", scheduled ? "定时抽帧" : "场景变化补帧");
                frame.put("imageData", "data:image/jpeg;base64," + Base64.getEncoder().encodeToString(Files.readAllBytes(image)));
                frames.add(frame);
            }
            Map<String, Object> videoInfo = new LinkedHashMap<>();
            videoInfo.put("filename", original); videoInfo.put("durationMs", Math.round(duration * 1000));
            videoInfo.put("width", width); videoInfo.put("height", height); videoInfo.put("sizeBytes", upload.getSize());
            Map<String, Object> result = new LinkedHashMap<>();
            result.put("video", videoInfo); result.put("fps", fps); result.put("frames", frames);
            result.put("duplicateFramesRemoved", 0); result.put("duplicateNote", "已启用相邻重复帧过滤；过滤数量暂未单独统计。");
            result.put("elapsedMs", (System.nanoTime() - started) / 1_000_000L);
            result.put("cleanup", "服务器临时视频和帧图已在请求结束时清理；缩略图仅保留在当前页面内存中。");
            return result;
        } finally {
            deleteTree(temp);
        }
    }

    private Map<String, Object> checkBinary(String name) {
        Path path = ffmpegBin.resolve(name);
        Map<String, Object> item = new LinkedHashMap<>(); item.put("name", name);
        item.put("installed", Files.isRegularFile(path));
        if (!Files.isRegularFile(path)) { item.put("message", "项目内未找到程序文件。"); return item; }
        try {
            String version = run(List.of(path.toString(), "-version"), Duration.ofSeconds(10));
            item.put("callable", true); item.put("version", version.lines().findFirst().orElse("版本信息不可读"));
            item.put("sha256", sha256(path)); item.put("message", "程序可以启动。");
        } catch (Exception e) { item.put("callable", false); item.put("message", "文件存在，但无法启动：" + e.getMessage()); }
        return item;
    }

    private void requireBinary(String name) {
        Map<String, Object> status = checkBinary(name);
        if (!Boolean.TRUE.equals(status.get("installed")) || !Boolean.TRUE.equals(status.get("callable")))
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "本机组件自检未通过：" + name + "。请运行环境自检并检查项目内 FFmpeg 文件。");
    }

    private JsonNode readProbe(Path video) throws Exception {
        String json = run(List.of(ffmpegBin.resolve("ffprobe.exe").toString(), "-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height", "-of", "json", video.toString()), Duration.ofSeconds(30));
        return mapper.readTree(json);
    }

    private String run(List<String> command, Duration timeout) throws Exception {
        Process process = new ProcessBuilder(command).redirectErrorStream(true).start();
        var outputFuture = java.util.concurrent.CompletableFuture.supplyAsync(() -> {
            try (var input = process.getInputStream()) { return input.readAllBytes(); }
            catch (IOException e) { throw new java.util.concurrent.CompletionException(e); }
        });
        boolean done = process.waitFor(timeout.toMillis(), java.util.concurrent.TimeUnit.MILLISECONDS);
        if (!done) {
            process.destroyForcibly();
            outputFuture.cancel(true);
            throw new IOException("本机 FFmpeg 处理超时，请降低抽帧频率或确认视频时长不超过 60 秒后重试。");
        }
        String output = new String(outputFuture.get(10, java.util.concurrent.TimeUnit.SECONDS), java.nio.charset.StandardCharsets.UTF_8);
        if (process.exitValue() != 0) throw new IOException(output.length() > 500 ? output.substring(output.length() - 500) : output);
        return output;
    }

    private String sha256(Path path) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        try (var in = Files.newInputStream(path)) { byte[] b = new byte[65536]; int n; while ((n=in.read(b))>0) md.update(b,0,n); }
        return HexFormat.of().formatHex(md.digest()).toUpperCase(Locale.ROOT);
    }

    private void deleteTree(Path dir) {
        if (dir == null) return;
        try (Stream<Path> paths = Files.walk(dir)) { paths.sorted(Comparator.reverseOrder()).forEach(p -> { try { Files.deleteIfExists(p); } catch (IOException ignored) { } }); }
        catch (IOException ignored) { }
    }
}
