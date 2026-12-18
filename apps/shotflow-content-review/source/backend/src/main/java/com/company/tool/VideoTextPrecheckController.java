package com.company.tool;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.util.*;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import java.util.concurrent.ConcurrentHashMap;

@RestController
public class VideoTextPrecheckController {
    private static final long MAX_BYTES = 200L * 1024 * 1024;
    private static final double MAX_SECONDS = 60.0;
    private static final Pattern SHOWINFO_TIME = Pattern.compile("pts_time:([0-9.]+)");
    private static final Pattern NORMALIZE = Pattern.compile("[\\p{Punct}\\p{Z}\\s]+", Pattern.UNICODE_CHARACTER_CLASS);

    private final ObjectMapper json;
    private final PrecheckService precheck;
    private final Path root = Path.of(".local", "tools").toAbsolutePath().normalize();
    private final Path project = Path.of(".").toAbsolutePath().normalize();
    private final Path ffmpeg = configuredPath("SHOTFLOW_FFMPEG", ".local/tools/ffmpeg/package/ffmpeg-9.1-essentials_build/bin/ffmpeg.exe");
    private final Path ffprobe = configuredPath("SHOTFLOW_FFPROBE", ".local/tools/ffmpeg/package/ffmpeg-9.1-essentials_build/bin/ffprobe.exe");
    private final Path whisper = configuredPath("SHOTFLOW_WHISPER", ".local/tools/whisper.cpp/whisper-cli.exe");
    private final Path whisperModel = root.resolve("whisper.cpp/models/ggml-small-q5_1.bin");
    private final Path ocrPython = configuredPath("SHOTFLOW_OCR_PYTHON", ".local/toolchains/python/python.exe");
    private final Path ocrScript = configuredPath("SHOTFLOW_OCR_WORKER", ".local/tools/rapidocr/worker.py");
    private final Path ocrDetModel = root.resolve("rapidocr/site-packages/rapidocr/models/PP-OCRv6_det_small.onnx");
    private final Path ocrRecModel = root.resolve("rapidocr/site-packages/rapidocr/models/PP-OCRv6_rec_small.onnx");
    private final Path ocrClsModel = root.resolve("rapidocr/site-packages/rapidocr/models/ch_ppocr_mobile_v2.0_cls_mobile.onnx");
    private final Path melottsPython = configuredPath("SHOTFLOW_MELOTTS_PYTHON", ".local/tools/melotts/venv/Scripts/python.exe");
    private final Path melottsWorker = root.resolve("melotts/worker.py");
    private final Path melottsCheckpoint = root.resolve("melotts/models/melotts-chinese/checkpoint.pth");
    private final Path melottsConfig = root.resolve("melotts/models/melotts-chinese/config.json");
    private final Path melottsBert = root.resolve("melotts/models/bert-base-multilingual-uncased/model.safetensors");
    private final Path componentManifest = project.resolve("docs/视频文字组件清单.json");
    private final Path repairOutputDir = project.resolve(".local/data/video-repairs");
    private final Path ignoreRulesFile = project.resolve(".local/data/video-ocr-ignore-rules.json");
    private final Path visualMarksFile = project.resolve(".local/data/video-visual-marks.json");
    private final Map<String, Path> repairOutputs = new ConcurrentHashMap<>();

    public VideoTextPrecheckController(ObjectMapper json, PrecheckService precheck) { this.json = json; this.precheck = precheck; }

    private static Path configuredPath(String key, String fallback) {
        String value = System.getenv(key);
        return Path.of(value == null || value.isBlank() ? fallback : value).toAbsolutePath().normalize();
    }

    @PostMapping("/api/video/text-precheck")
    public Map<String, Object> precheckVideo(@RequestParam("file") MultipartFile upload,
                                              @RequestParam(defaultValue = "2") double fps,
                                              @RequestParam(defaultValue = "lower_third") String ocrRegion,
                                              @RequestParam(defaultValue = "true") boolean includeTestRules) throws Exception {
        if (upload.isEmpty() || upload.getSize() > MAX_BYTES || upload.getSize() == 0)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "请选择不超过 200MB 的 MP4 文件。");
        if (upload.getOriginalFilename() == null || !upload.getOriginalFilename().toLowerCase(Locale.ROOT).endsWith(".mp4"))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "目前只支持 MP4 文件。");
        if (fps < 0.5 || fps > 4.0) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "抽帧频率需在每秒 0.5 至 4 帧之间。");
        if (!Set.of("lower_third", "lower_half", "full").contains(ocrRegion))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "字幕识别区域无效，请重新选择。");
        if (!Files.isRegularFile(whisper) || !Files.isRegularFile(whisperModel) || !Files.isRegularFile(ocrPython) || !Files.isRegularFile(ocrScript))
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "语音识别或 OCR 组件尚未就绪。页面环境自检会逐项说明；当前不会生成模拟识别结果。");

        long started = System.nanoTime();
        Path temp = Files.createTempDirectory("local-video-text-precheck-");
        try {
            Path video = temp.resolve("input.mp4"); upload.transferTo(video);
            String videoFingerprint = sha256(video);
            JsonNode info = json.readTree(run(List.of(ffprobe.toString(), "-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height", "-of", "json", video.toString()), Duration.ofSeconds(30)));
            double duration = info.path("format").path("duration").asDouble(-1);
            int width = -1, height = -1;
            for (JsonNode stream : info.path("streams")) if ("video".equals(stream.path("codec_type").asText())) { width = stream.path("width").asInt(-1); height = stream.path("height").asInt(-1); break; }
            if (duration <= 0 || duration > MAX_SECONDS || width <= 0 || height <= 0 || width > 1080 || height > 1920)
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "视频时长、分辨率或文件格式不符合限制（最长 60 秒，最高 1080×1920）。");

            Path audio = temp.resolve("audio.wav");
            long audioStarted = System.nanoTime();
            run(List.of(ffmpeg.toString(), "-hide_banner", "-loglevel", "error", "-i", video.toString(), "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-y", audio.toString()), Duration.ofMinutes(2));
            long audioMs = elapsed(audioStarted);

            long modelCopyStarted = System.nanoTime();
            Path stagedModel = temp.resolve("ggml-small-q5_1.bin");
            Files.copy(whisperModel, stagedModel, StandardCopyOption.REPLACE_EXISTING);
            long modelPrepMs = elapsed(modelCopyStarted);

            Path transcriptPrefix = temp.resolve("transcript");
            long asrStarted = System.nanoTime();
            run(List.of(whisper.toString(), "-m", stagedModel.toString(), "-f", audio.toString(), "-l", "zh", "-ng", "-oj", "-of", transcriptPrefix.toString(), "-np", "-t", "4"), Duration.ofMinutes(5));
            long asrMs = elapsed(asrStarted);
            JsonNode transcript = json.readTree(Files.readString(temp.resolve("transcript.json")));

            Path frames = Files.createDirectory(temp.resolve("frames"));
            long ocrStarted = System.nanoTime();
            String fpsText = String.format(Locale.ROOT, "%.3f", fps);
            String frameFilter = "fps=" + fpsText + ",scale='min(1536,iw)':'min(1536,ih)':force_original_aspect_ratio=decrease,showinfo";
            String frameLog = run(List.of(ffmpeg.toString(), "-hide_banner", "-loglevel", "info", "-i", video.toString(), "-vf", frameFilter, "-q:v", "4", "-y", frames.resolve("frame-%04d.jpg").toString()), Duration.ofMinutes(3));
            List<Long> frameTimes = new ArrayList<>();
            Matcher frameMatcher = SHOWINFO_TIME.matcher(frameLog);
            while (frameMatcher.find()) try { frameTimes.add(Math.round(Double.parseDouble(frameMatcher.group(1)) * 1000)); } catch (NumberFormatException ignored) { }
            List<String> imagePaths;
            try (Stream<Path> paths = Files.list(frames)) { imagePaths = paths.filter(p -> p.toString().toLowerCase(Locale.ROOT).endsWith(".jpg")).sorted().map(Path::toString).toList(); }
            Path timestampsFile = temp.resolve("frame-timestamps.json");
            Files.writeString(timestampsFile, json.writeValueAsString(frameTimes), StandardCharsets.UTF_8);
            long frameExtractionMs = elapsed(ocrStarted);
            Path ocrOutput = temp.resolve("ocr.json");
            List<String> ocrCommand = new ArrayList<>(List.of(ocrPython.toString(), ocrScript.toString(), "--output", ocrOutput.toString(), "--fps", fpsText, "--timestamps-file", timestampsFile.toString(), "--region", ocrRegion));
            ocrCommand.addAll(imagePaths);
            long ocrWorkerStarted = System.nanoTime();
            run(ocrCommand, Duration.ofMinutes(5));
            long ocrWorkerMs = elapsed(ocrWorkerStarted);
            JsonNode ocr = json.readTree(Files.readString(ocrOutput));
            long ocrMs = elapsed(ocrStarted);

            long rulesStarted = System.nanoTime();
            List<Map<String, Object>> events = new ArrayList<>(), ignoredText = new ArrayList<>();
            ObjectNode ignoreConfig = readIgnoreRules();
            String ruleVersion = "未标注版本";
            for (JsonNode segment : transcript.path("transcription")) {
                String text = segment.path("text").asText("").trim();
                if (text.isBlank()) continue;
                double noSpeech = segment.path("no_speech_prob").asDouble(-1);
                if (noSpeech >= 0.60) continue;
                long from = whisperTime(segment.path("offsets").path("from"), segment.path("start"));
                long to = whisperTime(segment.path("offsets").path("to"), segment.path("end"));
                Map<String,Object> event = makeEvent("voice", text, from, Math.max(from, to), null, "语音识别未提供可靠置信度；显示为无", null);
                JsonNode checks = precheck.analyze(text, includeTestRules); ruleVersion = checks.path("ruleVersion").asText(ruleVersion);
                event.put("findings", checks.path("findings")); event.put("riskLevel", maxRisk(checks.path("findings")));
                event.put("ruleVersion", ruleVersion); event.put("manualReviewRequired", true); events.add(event);
            }
            for (JsonNode item : ocr.path("items")) {
                String text = item.path("text").asText("").trim(); if (text.isBlank()) continue;
                long from = item.path("timestampMs").asLong();
                String ignoreReason = ignoreReason(text, ignoreConfig);
                if (ignoreReason != null) {
                    ignoredText.add(Map.of("text", text, "timestampMs", from, "reason", ignoreReason,
                        "sourceFrameIndex", item.path("sourceFrameIndex").asInt(-1)));
                    continue;
                }
                long to = Math.min(Math.round(duration * 1000), from + Math.max(500, Math.round(1000 / fps)));
                Object confidence = item.hasNonNull("confidence") ? item.path("confidence").asDouble() : null;
                Map<String,Object> event = makeEvent("onscreen_text", text, from, to, confidence, confidence == null ? "無" : "模型輸出", null);
                int sourceFrameIndex = item.path("sourceFrameIndex").asInt(-1);
                event.put("sourceFrameIndices", sourceFrameIndex > 0 ? new ArrayList<>(List.of(sourceFrameIndex)) : new ArrayList<>());
                event.put("sourceFrameTimesMs", new ArrayList<>(List.of(from)));
                if (item.path("box").isObject()) event.put("box", item.path("box"));
                JsonNode checks = precheck.analyze(text, includeTestRules); ruleVersion = checks.path("ruleVersion").asText(ruleVersion);
                event.put("findings", checks.path("findings")); event.put("riskLevel", maxRisk(checks.path("findings")));
                if (item.path("timeEstimated").asBoolean(false)) event.put("timestampState", "帧时间戳无法精确匹配；需人工判断");
                event.put("ruleVersion", ruleVersion); events.add(event);
            }
            mergeAdjacentOcrEvents(events, Math.max(100, Math.round(1000 / fps) / 4));
            associateExactMatches(events);
            events.sort(Comparator.comparingLong(e -> ((Number)e.get("startMs")).longValue()));
            Map<String,Object> result = new LinkedHashMap<>();
            result.put("video", Map.of("filename", Optional.ofNullable(upload.getOriginalFilename()).orElse("video.mp4"), "durationMs", Math.round(duration * 1000), "width", width, "height", height));
            result.put("events", events); result.put("ruleVersion", ruleVersion);
            result.put("testRulesIncluded",includeTestRules);
            result.put("videoFingerprint", videoFingerprint); result.put("ignoredTextItems", ignoredText);
            result.put("ignoreRulesVersion", ignoreConfig.path("version").asText("local-ignore-v1"));
            result.put("visualModelInterface", Map.of("status", "reserved", "offline", true, "message", "本阶段仅支持人工画面标记；视觉模型接口预留，未接入模型或外部服务。"));
            result.put("analyzedAt", OffsetDateTime.now(ZoneId.of("Asia/Shanghai")).toString());
            result.put("workflowVersion", "2B-local-text-v1");
            result.put("tools", Map.of("asr", "whisper.cpp CPU / ggml-small-q5_1", "ocr", "RapidOCR 3.10.0 + ONNX Runtime CPU", "rules", "本地结构化规则库"));
            JsonNode ocrStats = ocr.path("stats");
            result.put("elapsedMs", elapsed(started));
            Map<String,Object> timingResults = new LinkedHashMap<>();
            timingResults.put("audioPrepMs",audioMs); timingResults.put("modelPrepMs",modelPrepMs); timingResults.put("asrMs",asrMs);
            timingResults.put("ocrMs",ocrMs); timingResults.put("ocrFrameExtractionMs",frameExtractionMs);
            timingResults.put("ocrCropMs",ocrStats.path("cropMs").asLong()); timingResults.put("ocrDedupMs",ocrStats.path("dedupMs").asLong());
            timingResults.put("ocrInferenceMs",ocrStats.path("inferenceMs").asLong()); timingResults.put("ocrModelLoadMs",ocrStats.path("engineLoadMs").asLong());
            timingResults.put("ruleMatchMs",elapsed(rulesStarted));
            timingResults.put("ocrWorkerOverheadMs",Math.max(0,ocrWorkerMs-ocrStats.path("cropMs").asLong()-ocrStats.path("dedupMs").asLong()-ocrStats.path("inferenceMs").asLong()-ocrStats.path("engineLoadMs").asLong()));
            result.put("timings", timingResults);
            result.put("ocrStats", ocrStats);
            result.put("ocrRegion", ocrRegion);
            result.put("voiceActivityDetection", "当前 whisper.cpp 集成不含独立 VAD 模型；音乐/静音误识别需人工复核，no_speech_prob 高于 0.60 的片段已过滤。");
            result.put("cleanup", "服务器临时视频、音频与帧图已在本次请求结束时清除；结果只保存在当前页面内存中。");
            return result;
        } finally { deleteTree(temp); }
    }

    @PostMapping(value = "/api/video/text-precheck-partial", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public Map<String,Object> partialPrecheck(@RequestParam("file") MultipartFile upload,
            @RequestParam("windows") String windowsJson, @RequestParam(defaultValue = "2") double fps,
            @RequestParam(defaultValue = "lower_third") String ocrRegion,
            @RequestParam(defaultValue = "true") boolean includeTestRules) throws Exception {
        if (upload.isEmpty() || upload.getSize() > MAX_BYTES || upload.getOriginalFilename() == null || !upload.getOriginalFilename().toLowerCase(Locale.ROOT).endsWith(".mp4"))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "请选择不超过 200MB 的 MP4 视频。");
        JsonNode requested = json.readTree(windowsJson);
        if (!requested.isArray() || requested.isEmpty() || requested.size() > 20)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "局部复检时间窗口无效；请改用整条视频重测。");
        long started = System.nanoTime(); Path temp = Files.createTempDirectory("local-video-partial-recheck-");
        try {
            Path input = temp.resolve("input.mp4"); upload.transferTo(input);
            JsonNode info = json.readTree(run(List.of(ffprobe.toString(), "-v", "error", "-show_entries", "format=duration", "-of", "json", input.toString()), Duration.ofSeconds(30)));
            double duration = info.path("format").path("duration").asDouble(-1);
            if (duration <= 0 || duration > MAX_SECONDS) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "视频时长需在 60 秒以内。");
            List<long[]> windows = new ArrayList<>();
            for (JsonNode w : requested) {
                long from = Math.max(0, w.path("startMs").asLong(-1)), to = Math.min(Math.round(duration * 1000), w.path("endMs").asLong(-1));
                if (from < 0 || to <= from) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "局部复检时间范围无效。");
                windows.add(new long[]{from,to});
            }
            windows.sort(Comparator.comparingLong(w -> w[0]));
            List<long[]> mergedWindows = new ArrayList<>();
            for(long[] window:windows) if(!mergedWindows.isEmpty()&&window[0]<=mergedWindows.get(mergedWindows.size()-1)[1]+250) mergedWindows.get(mergedWindows.size()-1)[1]=Math.max(window[1],mergedWindows.get(mergedWindows.size()-1)[1]); else mergedWindows.add(window);
            windows=mergedWindows;
            long total = windows.stream().mapToLong(w -> w[1]-w[0]).sum();
            if (total > 25000) throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, "需要重测的范围超过 25 秒；为保证结果完整，请改用整条视频重测。");
            String fingerprint = sha256(input);
            List<Map<String,Object>> events = new ArrayList<>(); Map<String,Long> timings = new LinkedHashMap<>();
            Map<String,Object> template = null; long clipBuildMs = 0;
            for (int i=0;i<windows.size();i++) {
                long[] w=windows.get(i); double from=w[0]/1000.0, len=(w[1]-w[0])/1000.0;
                Path clip=temp.resolve("window-"+(i+1)+".mp4"); long clipStarted=System.nanoTime();
                run(List.of(ffmpeg.toString(), "-hide_banner", "-loglevel", "error", "-ss", String.format(Locale.ROOT,"%.3f",from), "-i", input.toString(), "-t", String.format(Locale.ROOT,"%.3f",len), "-map", "0:v:0", "-map", "0:a?", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "24", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", "-y", clip.toString()), Duration.ofMinutes(2));
                clipBuildMs += elapsed(clipStarted);
                Map<String,Object> partial=precheckVideo(new FileBackedMultipartFile("window-"+(i+1)+".mp4",clip),fps,ocrRegion,includeTestRules);
                if (template == null) template = partial;
                Object eventObject=partial.get("events"); if (eventObject instanceof List<?> list) for(Object value:list) if(value instanceof Map<?,?> raw) {
                    @SuppressWarnings("unchecked") Map<String,Object> event=(Map<String,Object>)raw;
                    event.put("startMs", ((Number)event.get("startMs")).longValue()+w[0]); event.put("endMs", ((Number)event.get("endMs")).longValue()+w[0]);
                    if(event.get("sourceFrameTimesMs") instanceof List<?> times) { List<Long> shifted=times.stream().map(t->((Number)t).longValue()+w[0]).toList(); event.put("sourceFrameTimesMs",shifted); }
                    event.put("partialWindowStartMs",w[0]); event.put("partialWindowEndMs",w[1]); events.add(event);
                }
                Object timingObject=partial.get("timings"); if(timingObject instanceof Map<?,?> map) map.forEach((k,v)->timings.merge(String.valueOf(k),((Number)v).longValue(),Long::sum));
            }
            associateExactMatches(events); events.sort(Comparator.comparingLong(e->((Number)e.get("startMs")).longValue()));
            Map<String,Object> result=new LinkedHashMap<>(template==null?Map.of():template);
            result.put("events",events); result.put("videoFingerprint",fingerprint); result.put("timings",timings);
            timings.put("partialClipBuildMs",clipBuildMs); result.put("elapsedMs",elapsed(started));
            result.put("retestMode","partial"); result.put("retestedWindows",windows.stream().map(w->Map.of("startMs",w[0],"endMs",w[1])).toList());
            result.put("cleanup","局部复检临时片段、视频、音频和帧图已在本次请求结束时清除；结果只保存在当前页面内存中。");
            return result;
        } finally { deleteTree(temp); }
    }

    @GetMapping("/api/video/text-environment")
    public Map<String,Object> textEnvironment() {
        return Map.of("asr", status("whisper.cpp CPU", whisper, whisperModel), "ocr", status("RapidOCR + ONNX Runtime", ocrPython, ocrScript),
            "tts", melottsStatus(), "offlineRuntime", true);
    }

    @GetMapping("/api/video/ignore-rules")
    public synchronized ObjectNode ignoreRules() { return readIgnoreRules(); }

    @PostMapping("/api/video/ignore-rules")
    public synchronized ObjectNode saveIgnoreRules(@RequestBody JsonNode incoming) throws IOException {
        boolean ignoreShortNumbers = incoming.path("ignoreShortNumbers").asBoolean(false);
        JsonNode keywords = incoming.path("keywords");
        if (!keywords.isArray() || keywords.size() > 100) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "固定忽略文字最多 100 条。");
        ObjectNode saved = json.createObjectNode().put("version", "local-ignore-" + UUID.randomUUID().toString().substring(0, 8))
            .put("updatedAt", OffsetDateTime.now(ZoneId.of("Asia/Shanghai")).toString()).put("ignoreShortNumbers", ignoreShortNumbers);
        var list = saved.putArray("keywords"); Set<String> seen = new HashSet<>();
        for (JsonNode item : keywords) {
            String value = item.asText("").trim();
            if (value.isEmpty() || value.length() > 80) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "忽略文字不能为空且每条不超过 80 字。");
            if (seen.add(normalize(value))) list.add(value);
        }
        Files.createDirectories(ignoreRulesFile.getParent()); json.writerWithDefaultPrettyPrinter().writeValue(ignoreRulesFile.toFile(), saved);
        return saved;
    }

    @PostMapping("/api/video/manual-mark")
    public synchronized ObjectNode addManualVisualMark(@RequestBody JsonNode request) throws IOException {
        String fingerprint = request.path("videoFingerprint").asText("");
        long timestamp = request.path("timestampMs").asLong(-1);
        String category = request.path("category").asText("").trim(), note = request.path("note").asText("").trim();
        if (!fingerprint.matches("[A-Fa-f0-9]{64}") || timestamp < 0 || category.isEmpty() || category.length() > 60 || note.length() > 300)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "画面标记信息不完整或长度不符合要求。");
        Files.createDirectories(visualMarksFile.getParent());
        ArrayNode marks = Files.isRegularFile(visualMarksFile) ? (ArrayNode)json.readTree(visualMarksFile.toFile()) : json.createArrayNode();
        ObjectNode mark = json.createObjectNode().put("markId", UUID.randomUUID().toString()).put("videoFingerprint", fingerprint)
            .put("timestampMs", timestamp).put("category", category).put("note", note)
            .put("createdAt", OffsetDateTime.now(ZoneId.of("Asia/Shanghai")).toString()).put("manualReviewRequired", true);
        marks.add(mark); json.writerWithDefaultPrettyPrinter().writeValue(visualMarksFile.toFile(), marks);
        return mark;
    }

    @GetMapping("/api/video/manual-marks")
    public synchronized List<JsonNode> manualVisualMarks(@RequestParam String videoFingerprint) throws IOException {
        if (!videoFingerprint.matches("[A-Fa-f0-9]{64}")) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "视频指纹无效。");
        if (!Files.isRegularFile(visualMarksFile)) return List.of();
        JsonNode marks = json.readTree(visualMarksFile.toFile()); List<JsonNode> matches = new ArrayList<>();
        for (JsonNode mark : marks) if (videoFingerprint.equalsIgnoreCase(mark.path("videoFingerprint").asText())) matches.add(mark);
        return matches;
    }

    private ObjectNode readIgnoreRules() {
        try {
            if (Files.isRegularFile(ignoreRulesFile)) return (ObjectNode)json.readTree(ignoreRulesFile.toFile());
            ObjectNode defaults = json.createObjectNode().put("version", "local-ignore-v1").put("ignoreShortNumbers", false);
            defaults.putArray("keywords"); return defaults;
        } catch (IOException ex) { throw new IllegalStateException("读取本机 OCR 忽略规则失败。", ex); }
    }
    private String ignoreReason(String text, JsonNode config) {
        if (config.path("ignoreShortNumbers").asBoolean(false) && text.matches("[0-9０-９]{1,4}")) return "已启用：短数字编号";
        for (JsonNode keyword : config.path("keywords")) {
            String value = keyword.asText("");
            if (!normalize(value).isEmpty() && normalize(text).contains(normalize(value))) return "已配置忽略文字：" + value;
        }
        return null;
    }

    @PostMapping(value = "/api/video/repair", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public Map<String,Object> repairVideo(@RequestParam("file") MultipartFile upload,
                                          @RequestParam("actions") String actionsJson) throws Exception {
        if (upload.isEmpty() || upload.getSize() > MAX_BYTES || upload.getOriginalFilename() == null
            || !upload.getOriginalFilename().toLowerCase(Locale.ROOT).endsWith(".mp4"))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "请选择不超过 200MB 的 MP4 视频。");
        JsonNode requested = json.readTree(actionsJson);
        if (!requested.isArray() || requested.isEmpty() || requested.size() > 100)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "请至少选择一项修复动作，最多 100 项。");
        long started = System.nanoTime();
        Path temp = Files.createTempDirectory("local-video-repair-");
        try {
            Path input = temp.resolve("input.mp4"); upload.transferTo(input);
            JsonNode info = json.readTree(run(List.of(ffprobe.toString(), "-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height,start_time,duration", "-of", "json", input.toString()), Duration.ofSeconds(30)));
            double duration = info.path("format").path("duration").asDouble(-1);
            boolean hasAudio = false;
            int width = -1, height = -1;
            for (JsonNode stream : info.path("streams")) {
                if ("audio".equals(stream.path("codec_type").asText())) hasAudio = true;
                if ("video".equals(stream.path("codec_type").asText())) { width = stream.path("width").asInt(-1); height = stream.path("height").asInt(-1); }
            }
            if (duration <= 0 || duration > MAX_SECONDS) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "视频时长需在 60 秒以内。");
            if (width <= 0 || height <= 0 || width > 1080 || height > 1920)
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "视频分辨率超过 1080×1920 或无法读取，请先压缩或人工处理。");

            List<String> videoFilters = new ArrayList<>(), audioFilters = new ArrayList<>();
            List<JsonNode> maskActions = new ArrayList<>(), cutActions = new ArrayList<>();
            List<Map<String,Object>> voiceReplaceActions = new ArrayList<>();
            List<Map<String,Object>> actionResults = new ArrayList<>();
            int subtitleIndex = 0;
            for (JsonNode action : requested) {
                String layer = action.path("sourceLayer").asText();
                String kind = action.path("action").asText();
                long fromMs = action.path("startMs").asLong(-1), toMs = action.path("endMs").asLong(-1);
                Map<String,Object> status = new LinkedHashMap<>();
                status.put("eventId", action.path("eventId").asText("")); status.put("sourceLayer", layer);
                status.put("text", action.path("text").asText("")); status.put("startMs", fromMs); status.put("endMs", toMs);
                status.put("action", kind);
                status.put("groupId", action.path("groupId").asText(""));
                if (fromMs < 0 || toMs <= fromMs || fromMs >= duration * 1000 || toMs > duration * 1000 + 1000) {
                    status.put("result", "需人工处理：时间范围无效"); status.put("manualReviewRequired", true); actionResults.add(status); continue;
                }
                double from = fromMs / 1000.0, to = Math.min(duration, toMs / 1000.0);
                String enable = String.format(Locale.ROOT, "between(t,%.3f,%.3f)", from, to);
                if ("onscreen_text".equals(layer) && "mask".equals(kind)) {
                    JsonNode box = action.path("box");
                    if (!validBox(box)) {
                        status.put("result", "需人工处理：OCR 未提供可靠文字区域，未自动遮罩"); status.put("manualReviewRequired", true); actionResults.add(status); continue;
                    }
                    maskActions.add(action);
                    String maskStyle = action.path("maskStyle").asText("gaussian");
                    if (!Set.of("gaussian","mosaic").contains(maskStyle)) maskStyle="gaussian";
                    status.put("maskStyle", maskStyle);
                    status.put("result", "已在文字区域添加扩边模糊/马赛克遮罩；请人工检查边缘和残留文字"); status.put("manualReviewRequired", true);
                } else if ("voice".equals(layer) && "mute_subtitle".equals(kind)) {
                    if (!hasAudio) {
                        status.put("result", "需人工处理：视频没有可处理的音轨"); status.put("manualReviewRequired", true); actionResults.add(status); continue;
                    }
                    audioFilters.add("volume=0:enable='" + enable + "'");
                    String replacement = action.path("replacement").asText("").trim();
                    boolean subtitleAdded = false;
                    String font = "simhei".equals(action.path("subtitleStyle").path("font").asText("msyh")) ? "simhei.ttf" : "msyh.ttc";
                    Path fontPath = Path.of("C:/Windows/Fonts",font);
                    if (!replacement.isEmpty() && Files.isRegularFile(fontPath)) {
                        Path textFile = temp.resolve("replacement-" + (++subtitleIndex) + ".txt");
                        Files.writeString(textFile, replacement.replace("\r", " ").replace("\n", " "), StandardCharsets.UTF_8);
                        String fontFile = escapeFilterPath(fontPath);
                        String textPath = escapeFilterPath(textFile);
                        int requestedSize=action.path("subtitleStyle").path("fontSize").asInt(28); if(!Set.of(24,28,34).contains(requestedSize))requestedSize=28;
                        String color="yellow".equals(action.path("subtitleStyle").path("color").asText("white"))?"0xFFF2A6":"white";
                        double subtitleY=0.78;
                        if("near_original".equals(action.path("subtitleStyle").path("position").asText("near_original"))&&validBox(action.path("box"))) {
                            JsonNode sourceBox=action.path("box"); subtitleY=Math.min(0.90,Math.max(0.56,sourceBox.path("y").asDouble()+sourceBox.path("height").asDouble()+0.012));
                        }
                        videoFilters.add(String.format(Locale.ROOT,"drawtext=fontfile='%s':textfile='%s':expansion=none:fontsize=h*%.5f:fontcolor=%s:box=1:boxcolor=black@0.72:boxborderw=12:x=(w-text_w)/2:y=h*%.5f:enable='%s'",fontFile,textPath,requestedSize/1080.0,color,subtitleY,enable));
                        subtitleAdded = true;
                    }
                    status.put("result", subtitleAdded ? "已静音并补充替代字幕；原句时间仍需人工确认" : "已静音；替代字幕因缺少文字或本机字体而需人工处理");
                    status.put("manualReviewRequired", true); status.put("replacement", replacement);
                } else if ("onscreen_text".equals(layer) && "mark_only".equals(kind)) {
                    status.put("result", "仅记录屏幕文字风险，不改变音视频内容"); status.put("manualReviewRequired", true);
                } else if ("voice".equals(layer) && "skip_cut".equals(kind)) {
                    cutActions.add(action);
                    status.put("result", "已尝试同步跳剪该句；衔接点仍需人工检查"); status.put("manualReviewRequired", true);
                } else if ("voice".equals(layer) && "voice_replace".equals(kind)) {
                    if (!hasAudio) throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY, "该视频没有可处理的音轨，需人工处理；未生成成片。");
                    String replacement = action.path("replacement").asText("").trim();
                    if (replacement.isBlank()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "请先填写人工确认的替代口播文案。");
                    Path wav = temp.resolve("replacement-voice-" + (voiceReplaceActions.size() + 1) + ".wav");
                    Path requestFile = temp.resolve("tts-request-" + (voiceReplaceActions.size() + 1) + ".json");
                    ObjectNode ttsRequest = json.createObjectNode().put("text", replacement).put("output", wav.toAbsolutePath().toString());
                    json.writeValue(requestFile.toFile(), ttsRequest);
                    long ttsStarted = System.nanoTime();
                    String ttsOutput = run(List.of(melottsPython.toString(), melottsWorker.toString(), "--request", requestFile.toString()), Duration.ofMinutes(3));
                    long ttsElapsed = elapsed(ttsStarted);
                    JsonNode ttsResult = json.readTree(ttsOutput);
                    if (!ttsResult.path("ok").asBoolean(false) || !Files.isRegularFile(wav))
                        throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "本机替代配音生成失败：" + ttsResult.path("message").asText("请检查 MeloTTS 环境自检。"));
                    long generatedMs = ttsResult.path("durationMs").asLong(0), targetMs = toMs - fromMs;
                    double tempo = targetMs > 0 ? generatedMs / (double)targetMs : Double.POSITIVE_INFINITY;
                    if (generatedMs <= 0 || tempo < 0.90 || tempo > 1.10)
                        throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY, String.format(Locale.ROOT,
                            "替代配音时长无法在±10%%变速范围内对齐（生成 %.2f 秒，目标 %.2f 秒）；已停止输出成片，请人工处理。",
                            generatedMs / 1000.0, targetMs / 1000.0));
                    audioFilters.add("volume=0:enable='" + enable + "'");
                    boolean subtitleUpdated = false;
                    JsonNode subtitleBox = action.path("box");
                    if (validBox(subtitleBox)) {
                        maskActions.add(action);
                        String subtitleReplacement = action.path("replacement").asText("").trim();
                        String font = "simhei".equals(action.path("subtitleStyle").path("font").asText("msyh")) ? "simhei.ttf" : "msyh.ttc";
                        Path fontPath = Path.of("C:/Windows/Fonts", font);
                        if (Files.isRegularFile(fontPath)) {
                            Path textFile = temp.resolve("replacement-voice-subtitle-" + (++subtitleIndex) + ".txt");
                            Files.writeString(textFile, subtitleReplacement.replace("\r", " ").replace("\n", " "), StandardCharsets.UTF_8);
                            String fontFile = escapeFilterPath(fontPath), textPath = escapeFilterPath(textFile);
                            int requestedSize = action.path("subtitleStyle").path("fontSize").asInt(28);
                            if (!Set.of(24, 28, 34).contains(requestedSize)) requestedSize = 28;
                            String color = "yellow".equals(action.path("subtitleStyle").path("color").asText("white")) ? "0xFFF2A6" : "white";
                            double subtitleY = Math.min(0.90, Math.max(0.56, subtitleBox.path("y").asDouble() + subtitleBox.path("height").asDouble() + 0.012));
                            videoFilters.add(String.format(Locale.ROOT, "drawtext=fontfile='%s':textfile='%s':expansion=none:fontsize=h*%.5f:fontcolor=%s:box=1:boxcolor=black@0.72:boxborderw=12:x=(w-text_w)/2:y=h*%.5f:enable='%s'",
                                fontFile, textPath, requestedSize / 1080.0, color, subtitleY, enable));
                            subtitleUpdated = true;
                        }
                    }
                    Map<String,Object> voice = new LinkedHashMap<>();
                    voice.put("path", wav); voice.put("startMs", fromMs); voice.put("endMs", toMs);
                    voice.put("generatedMs", generatedMs); voice.put("targetMs", targetMs); voice.put("tempo", tempo);
                    voice.put("elapsedMs", ttsElapsed); voice.put("replacement", replacement);
                    voiceReplaceActions.add(voice);
                    status.put("generatedMs", generatedMs); status.put("targetMs", targetMs); status.put("tempo", tempo);
                    status.put("ttsElapsedMs", ttsElapsed); status.put("replacement", replacement);
                    status.put("subtitleUpdated", subtitleUpdated);
                    status.put("result", subtitleUpdated
                        ? "已生成通用替代配音并更新关联字幕；该时段原声和背景音乐会一起静音，人物口型不会改变"
                        : "已生成通用替代配音；该时段原声和背景音乐会一起静音，未找到可靠字幕区域或字体，字幕需人工同步");
                    status.put("manualReviewRequired", true); status.put("containsAiGeneratedVoice", true);
                } else if ("voice".equals(layer) && "mark_only".equals(kind)) {
                    status.put("result", "仅记录风险，不改变音视频内容"); status.put("manualReviewRequired", true);
                } else {
                    status.put("result", "需人工处理：当前动作与来源层不匹配"); status.put("manualReviewRequired", true);
                }
                actionResults.add(status);
            }
            if (!cutActions.isEmpty() && (cutActions.size() > 1 || !maskActions.isEmpty() || !audioFilters.isEmpty() || !videoFilters.isEmpty()))
                throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY, "跳剪目前请一次处理一条口播风险，不能与其他动作混合；请取消其他勾选后重试。");
            if (videoFilters.isEmpty() && audioFilters.isEmpty() && maskActions.isEmpty() && cutActions.isEmpty()) {
                if (actionResults.stream().noneMatch(a -> "mark_only".equals(a.get("action"))))
                    throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY, "所选动作都无法安全执行；未生成视频，请按每条结果提示人工处理。");
            }

            Files.createDirectories(repairOutputDir);
            String id = UUID.randomUUID().toString();
            Path output = repairOutputDir.resolve("repair-" + id + ".mp4");
            List<String> command = new ArrayList<>(List.of(ffmpeg.toString(), "-hide_banner", "-loglevel", "error", "-i", input.toString()));
            if (!cutActions.isEmpty()) {
                JsonNode cut = cutActions.get(0);
                double from = Math.max(0, cut.path("startMs").asLong() / 1000.0);
                double to = Math.min(duration, cut.path("endMs").asLong() / 1000.0);
                if (from <= 0.03 || to >= duration - 0.03 || to - from < 0.08)
                    throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY, "跳剪时间太靠近视频边缘或片段过短，需人工处理；未输出成片。");
                List<String> graph = new ArrayList<>();
                graph.add(String.format(Locale.ROOT, "[0:v]trim=start=0:end=%.3f,setpts=PTS-STARTPTS[v0]", from));
                if (hasAudio) graph.add(String.format(Locale.ROOT, "[0:a]atrim=start=0:end=%.3f,asetpts=PTS-STARTPTS[a0]", from));
                graph.add(String.format(Locale.ROOT, "[0:v]trim=start=%.3f:end=%.3f,setpts=PTS-STARTPTS[v1]", to, duration));
                if (hasAudio) graph.add(String.format(Locale.ROOT, "[0:a]atrim=start=%.3f:end=%.3f,asetpts=PTS-STARTPTS[a1]", to, duration));
                graph.add(hasAudio ? "[v0][a0][v1][a1]concat=n=2:v=1:a=1[vout][aout]" : "[v0][v1]concat=n=2:v=1:a=0[vout]");
                command.addAll(List.of("-filter_complex", String.join(";", graph), "-map", "[vout]"));
                if (hasAudio) command.addAll(List.of("-map", "[aout]"));
            } else if (!maskActions.isEmpty()) {
                List<String> graph = new ArrayList<>(); String current = "0:v"; int index = 0;
                for (JsonNode mask : maskActions) {
                    JsonNode box = mask.path("box");
                    int x0 = Math.max(0, (int)Math.floor((box.path("x").asDouble() - 0.012) * width));
                    int y0 = Math.max(0, (int)Math.floor((box.path("y").asDouble() - 0.012) * height));
                    int x1 = Math.min(width, (int)Math.ceil((box.path("x").asDouble() + box.path("width").asDouble() + 0.012) * width));
                    int y1 = Math.min(height, (int)Math.ceil((box.path("y").asDouble() + box.path("height").asDouble() + 0.012) * height));
                    int w = Math.max(2, x1 - x0), h = Math.max(2, y1 - y0);
                    double from = Math.max(0, mask.path("startMs").asLong() / 1000.0), to = Math.min(duration, mask.path("endMs").asLong() / 1000.0);
                    String enable = String.format(Locale.ROOT, "between(t,%.3f,%.3f)", from, to);
                    String source = "maskSrc" + index, patch = "maskPatch" + index, next = "maskBase" + (index + 1);
                    graph.add("[" + current + "]split[" + next + "][" + source + "]");
                    String style = mask.path("maskStyle").asText("gaussian");
                    String effect = "mosaic".equals(style)
                        ? String.format(Locale.ROOT, "scale=%d:%d:flags=neighbor,scale=%d:%d:flags=neighbor", Math.max(2,w/18), Math.max(2,h/18), w, h)
                        : "gblur=sigma=12:steps=2";
                    // Feather the patch alpha so the enlarged mask blends into the original frame.
                    String feather = "format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lt(min(min(X,W-X),min(Y,H-Y)),8),max(0,min(min(X,W-X),min(Y,H-Y))*32),255)'";
                    graph.add(String.format(Locale.ROOT, "[%s]crop=%d:%d:%d:%d,%s,%s[%s]", source, w, h, x0, y0, effect, feather, patch));
                    graph.add(String.format(Locale.ROOT, "[%s][%s]overlay=%d:%d:enable='%s'[%s]", next, patch, x0, y0, enable, "masked" + (index + 1)));
                    current = "masked" + (++index);
                }
                if (!videoFilters.isEmpty()) graph.add("[" + current + "]" + String.join(",", videoFilters) + "[vout]");
                else graph.add("[" + current + "]null[vout]");
                command.addAll(List.of("-filter_complex", String.join(";", graph), "-map", "[vout]", "-map", "0:a?"));
            } else command.addAll(List.of("-map", "0:v:0", "-map", "0:a?"));
            if (!videoFilters.isEmpty() && maskActions.isEmpty() && cutActions.isEmpty()) { command.add("-vf"); command.add(String.join(",", videoFilters)); }
            if (!audioFilters.isEmpty()) { command.add("-af"); command.add(String.join(",", audioFilters)); }
            Path intermediate = voiceReplaceActions.isEmpty() ? output : temp.resolve("video-with-muted-voice.mp4");
            command.addAll(List.of("-c:v", "libx264", "-preset", "ultrafast", "-crf", "23", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", "-y", intermediate.toString()));
            long encodeStarted = System.nanoTime();
            run(command, Duration.ofMinutes(5));
            long encodeElapsed = elapsed(encodeStarted);
            long mixElapsed = 0;
            if (!voiceReplaceActions.isEmpty()) {
                List<String> mixCommand = new ArrayList<>(List.of(ffmpeg.toString(), "-hide_banner", "-loglevel", "error", "-i", intermediate.toString()));
                for (Map<String,Object> voice : voiceReplaceActions) mixCommand.addAll(List.of("-i", ((Path)voice.get("path")).toString()));
                List<String> graph = new ArrayList<>();
                graph.add("[0:a]anull[base0]");
                String previous = "base0";
                int index = 0;
                for (Map<String,Object> voice : voiceReplaceActions) {
                    long startMs = ((Number)voice.get("startMs")).longValue();
                    long targetMs = ((Number)voice.get("targetMs")).longValue();
                    double tempo = ((Number)voice.get("tempo")).doubleValue();
                    String label = "tts" + index;
                    graph.add(String.format(Locale.ROOT, "[%d:a]atempo=%.6f,apad,atrim=duration=%.3f,adelay=delays=%d:all=1[%s]",
                        index + 1, tempo, targetMs / 1000.0, startMs, label));
                    String next = "mix" + (index + 1);
                    graph.add(String.format(Locale.ROOT, "[%s][%s]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[%s]", previous, label, next));
                    previous = next; index++;
                }
                graph.add("[" + previous + "]anull[aout]");
                mixCommand.addAll(List.of("-filter_complex", String.join(";", graph), "-map", "0:v:0", "-map", "[aout]",
                    "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", "-y", output.toString()));
                long mixStarted = System.nanoTime();
                run(mixCommand, Duration.ofMinutes(3));
                mixElapsed = elapsed(mixStarted);
            }
            JsonNode outputInfo = json.readTree(run(List.of(ffprobe.toString(), "-v", "error", "-show_entries", "format=duration:stream=codec_type,start_time,duration", "-of", "json", output.toString()), Duration.ofSeconds(30)));
            Map<String,Object> syncCheck = checkAvOffset(outputInfo, hasAudio);
            boolean syncNeedsManual = Boolean.TRUE.equals(syncCheck.get("manualReviewRequired"));
            if (syncNeedsManual) for (Map<String,Object> actionResult : actionResults) actionResult.put("manualReviewRequired", true);
            repairOutputs.put(id, output);
            Map<String,Object> result = new LinkedHashMap<>(); result.put("repairId", id);
            result.put("playUrl", "/api/video/repairs/" + id + "/file"); result.put("downloadUrl", "/api/video/repairs/" + id + "/file?download=true");
            result.put("actions", actionResults); result.put("syncCheck", syncCheck);
            result.put("ttsElapsedMs", voiceReplaceActions.stream().mapToLong(a -> ((Number)a.get("elapsedMs")).longValue()).sum());
            result.put("encodeElapsedMs", encodeElapsed); result.put("audioMixElapsedMs", mixElapsed);
            result.put("audioFallback", voiceReplaceActions.isEmpty() ? "未使用替代配音" : "替代配音区间内原声和背景音乐会一起静音；本机未安装人声分离组件");
            result.put("manualReviewRequired", syncNeedsManual || actionResults.stream().anyMatch(a -> Boolean.TRUE.equals(a.get("manualReviewRequired"))));
            result.put("elapsedMs", elapsed(started)); result.put("cleanup", "原始上传、临时音频和帧图在请求结束时清理；修复成片仅在本机保留，点击清除结果后删除。");
            return result;
        } finally { deleteTree(temp); }
    }

    @GetMapping(value = "/api/video/repairs/{id}/file", produces = "video/mp4")
    public ResponseEntity<Resource> repairedFile(@PathVariable String id, @RequestParam(defaultValue = "false") boolean download) {
        Path path = repairOutputs.get(id);
        if (path == null || !Files.isRegularFile(path)) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "修复结果已清除或本机服务已重启，请重新生成。");
        FileSystemResource resource = new FileSystemResource(path);
        return ResponseEntity.ok().contentType(MediaType.valueOf("video/mp4"))
            .header("Content-Disposition", (download ? "attachment" : "inline") + "; filename=reviewed-repair.mp4")
            .body(resource);
    }

    @PostMapping("/api/video/repairs/{id}/clear")
    public Map<String,String> clearRepairedFile(@PathVariable String id) {
        Path path = repairOutputs.remove(id);
        if (path != null) try { Files.deleteIfExists(path); } catch (IOException ex) { throw new IllegalStateException("删除本机修复文件失败，请稍后重试。"); }
        return Map.of("message", "本机修复视频已清除。");
    }

    private boolean validBox(JsonNode box) {
        if (!box.isObject()) return false;
        double x = box.path("x").asDouble(-1), y = box.path("y").asDouble(-1);
        double width = box.path("width").asDouble(-1), height = box.path("height").asDouble(-1);
        return x >= 0 && y >= 0 && width > 0 && height > 0 && x + width <= 1.01 && y + height <= 1.01;
    }
    Map<String,Object> checkAvOffset(JsonNode info, boolean expectedAudio) {
        Map<String,Object> result = new LinkedHashMap<>();
        if (!expectedAudio) {
            result.put("status", "无音轨；无需检查音画偏差"); result.put("manualReviewRequired", false); return result;
        }
        Double videoStart = null, audioStart = null, videoDuration = null, audioDuration = null;
        for (JsonNode stream : info.path("streams")) {
            double start = stream.path("start_time").asDouble(Double.NaN);
            double duration = stream.path("duration").asDouble(Double.NaN);
            if ("video".equals(stream.path("codec_type").asText())) {
                if (Double.isFinite(start)) videoStart = start;
                if (Double.isFinite(duration)) videoDuration = duration;
            }
            if ("audio".equals(stream.path("codec_type").asText())) {
                if (Double.isFinite(start)) audioStart = start;
                if (Double.isFinite(duration)) audioDuration = duration;
            }
        }
        if (videoStart == null || audioStart == null || videoDuration == null || audioDuration == null) {
            result.put("status", "无法从媒体时间信息确认音画起点及总时长，需人工检查"); result.put("manualReviewRequired", true); return result;
        }
        long startOffset = Math.round(Math.abs(videoStart - audioStart) * 1000);
        long durationOffset = Math.round(Math.abs(videoDuration - audioDuration) * 1000);
        long offset = Math.max(startOffset, durationOffset);
        result.put("startOffsetMs", startOffset); result.put("durationOffsetMs", durationOffset);
        result.put("maxOffsetMs", offset); result.put("thresholdMs", 500L);
        result.put("status", offset <= 500 ? "音画起点与总时长偏差在 0.5 秒阈值内；仍需试听复核" : "音画时间偏差超过 0.5 秒，需人工处理");
        result.put("manualReviewRequired", offset > 500); return result;
    }
    private String escapeFilterPath(Path path) { return path.toAbsolutePath().normalize().toString().replace("\\", "/").replace(":", "\\:").replace("'", "\\'"); }

    private Map<String,Object> melottsStatus() {
        Map<String,Object> result = new LinkedHashMap<>();
        result.put("name", "MeloTTS 中文通用配音（本机 CPU）");
        result.put("offlineOnly", true);
        boolean runtime = Files.isRegularFile(melottsPython) && Files.isRegularFile(melottsWorker);
        boolean models = Files.isRegularFile(melottsCheckpoint) && Files.isRegularFile(melottsConfig) && Files.isRegularFile(melottsBert);
        result.put("installed", runtime && models);
        result.put("executableFound", runtime);
        result.put("modelOrWorkerFound", models && Files.isRegularFile(melottsWorker));
        result.put("sha256Matched", false);
        result.put("callable", false);
        if (!runtime) result.put("message", "MeloTTS 项目内隔离 Python 环境尚未就绪；运行期间不会联网下载。");
        else if (!models) result.put("message", "MeloTTS 或中文语义模型文件尚未齐全；组件安装仍在进行，当前不可生成配音。");
        else {
            try {
                String output = run(List.of(melottsPython.toString(), melottsWorker.toString(), "--check"), Duration.ofSeconds(40));
                JsonNode check = json.readTree(output);
                result.put("callable", check.path("ok").asBoolean(false));
                result.put("sha256Matched", check.path("ok").asBoolean(false));
                result.put("message", check.path("message").asText("MeloTTS 离线自检未通过。"));
                result.put("files", check.path("files"));
            } catch (Exception ex) {
                result.put("message", "MeloTTS 本机离线自检失败；请检查组件清单和本机依赖。");
            }
        }
        return result;
    }

    private Map<String,Object> status(String name, Path executable, Path data) {
        boolean exe = Files.isRegularFile(executable), dataFile = Files.isRegularFile(data);
        boolean isOcr = name.startsWith("RapidOCR");
        boolean modelFiles = !isOcr || (Files.isRegularFile(ocrDetModel) && Files.isRegularFile(ocrRecModel) && Files.isRegularFile(ocrClsModel));
        boolean hashesMatch = exe && dataFile && modelFiles
            && shaMatchesManifest(executable)
            && (isOcr ? shaMatchesManifest(ocrDetModel) && shaMatchesManifest(ocrRecModel) && shaMatchesManifest(ocrClsModel) && shaMatchesManifest(data)
                      : shaMatchesManifest(data));
        boolean callable = false;
        String message = "本机项目目录中尚未找到组件或模型文件。运行时不会联网下载。";
        if (!modelFiles) message = "OCR 中文模型文件不完整；请检查项目内模型文件。";
        else if (exe && dataFile && !hashesMatch) message = "组件 SHA256 与本机清单不一致，请勿使用并重新核验组件文件。";
        else if (exe && dataFile && hashesMatch) {
            try {
                List<String> command = name.startsWith("whisper")
                    ? List.of(executable.toString(), "--help")
                    : List.of(executable.toString(), "-c", "import os,pathlib,ctypes; _dll_dirs=[]; _msvcp=[]; [(_dll_dirs.append(os.add_dll_directory(str(p.resolve()))),_msvcp.append(ctypes.WinDLL(str(p.resolve()/'msvcp140.dll')))) for p in pathlib.Path('.local/toolchains').glob('jdk-*/bin') if (p/'msvcp140.dll').is_file()]; import rapidocr,onnxruntime,cv2; from importlib.metadata import version; assert version('rapidocr') == '3.10.0' and version('onnxruntime') == '1.32.0'; print('RapidOCR/ONNX Runtime/OpenCV 版本与模型文件均通过检查')");
                run(command, Duration.ofSeconds(15));
                callable = true;
                message = callable ? "程序与模型/依赖文件已找到，基础调用自检通过。实际视频仍需人工复核。" : "已找到文件，但基础调用自检未通过。";
            } catch (Exception ex) { message = "已找到文件，但基础调用自检失败；请检查本机日志。"; }
        }
        Map<String,Object> result = new LinkedHashMap<>(); result.put("name", name); result.put("installed", exe && dataFile && modelFiles);
        result.put("callable", callable); result.put("executableFound", exe); result.put("modelOrWorkerFound", dataFile && modelFiles); result.put("sha256Matched", hashesMatch); result.put("message", message);
        return result;
    }
    private boolean shaMatchesManifest(Path path) {
        try {
            if (!Files.isRegularFile(componentManifest)) return false;
            String relative = project.relativize(path.toAbsolutePath().normalize()).toString().replace('\\', '/');
            JsonNode files = json.readTree(componentManifest.toFile()).path("installedFiles");
            for (JsonNode file : files) if (relative.equals(file.path("path").asText()))
                return sha256(path).equalsIgnoreCase(file.path("sha256").asText());
        } catch (Exception ignored) { }
        return false;
    }
    private String sha256(Path path) throws Exception {
        var digest = java.security.MessageDigest.getInstance("SHA-256");
        try (var input = Files.newInputStream(path)) {
            byte[] buffer = new byte[65536];
            int read;
            while ((read = input.read(buffer)) > 0) digest.update(buffer, 0, read);
        }
        return HexFormat.of().formatHex(digest.digest()).toUpperCase(Locale.ROOT);
    }
    private Map<String,Object> makeEvent(String layer, String text, long from, long to, Object confidence, String confidenceState, String group) {
        Map<String,Object> e = new LinkedHashMap<>(); e.put("eventId", UUID.randomUUID().toString()); e.put("groupId", group);
        e.put("sourceLayer", layer); e.put("text", text); e.put("startMs", from); e.put("endMs", to);
        e.put("confidence", confidence); e.put("confidenceState", confidenceState); e.put("ruleVersion", "未标注版本"); e.put("manualReviewRequired", true); return e;
    }
    void associateExactMatches(List<Map<String,Object>> events) {
        Map<String,List<Map<String,Object>>> byText = new HashMap<>();
        for (Map<String,Object> e : events) byText.computeIfAbsent(normalize(String.valueOf(e.get("text"))), k -> new ArrayList<>()).add(e);
        for (List<Map<String,Object>> group : byText.values()) if (group.size() > 1) {
            boolean voice = group.stream().anyMatch(e -> "voice".equals(e.get("sourceLayer")));
            boolean screen = group.stream().anyMatch(e -> "onscreen_text".equals(e.get("sourceLayer")));
            if (voice && screen) { String id = UUID.randomUUID().toString(); group.forEach(e -> e.put("groupId", id)); }
        }
    }
    void mergeAdjacentOcrEvents(List<Map<String,Object>> events, long toleranceMs) {
        events.sort(Comparator.comparingLong(e -> ((Number)e.get("startMs")).longValue()));
        List<Map<String,Object>> merged = new ArrayList<>();
        Map<String,Map<String,Object>> lastByTextAndRule = new HashMap<>();
        for (Map<String,Object> event : events) {
            if (!"onscreen_text".equals(event.get("sourceLayer"))) { merged.add(event); continue; }
            String key = normalize(String.valueOf(event.get("text"))) + "\u0000" + String.valueOf(event.get("findings"));
            Map<String,Object> previous = lastByTextAndRule.get(key);
            if (previous != null
                && ((Number)event.get("startMs")).longValue() <= ((Number)previous.get("endMs")).longValue() + toleranceMs) {
                previous.put("endMs", Math.max(((Number)previous.get("endMs")).longValue(), ((Number)event.get("endMs")).longValue()));
                previous.put("mergedFrames", ((Number)previous.getOrDefault("mergedFrames", 1)).intValue() + 1);
                Object firstConfidence = previous.get("confidence"), nextConfidence = event.get("confidence");
                if (firstConfidence instanceof Number a && nextConfidence instanceof Number b)
                    previous.put("confidence", Math.min(a.doubleValue(), b.doubleValue()));
                mergeFrameReferences(previous, event, "sourceFrameIndices");
                mergeFrameReferences(previous, event, "sourceFrameTimesMs");
                mergeBoxes(previous, event);
            } else { merged.add(event); lastByTextAndRule.put(key, event); }
        }
        merged.sort(Comparator.comparingLong(e -> ((Number)e.get("startMs")).longValue()));
        events.clear(); events.addAll(merged);
    }
    private void mergeFrameReferences(Map<String,Object> target, Map<String,Object> source, String key) {
        List<Object> values = new ArrayList<>();
        Object existing = target.get(key), added = source.get(key);
        if (existing instanceof Collection<?> collection) values.addAll(collection);
        if (added instanceof Collection<?> collection) values.addAll(collection);
        target.put(key, new ArrayList<>(new LinkedHashSet<>(values)));
    }
    private void mergeBoxes(Map<String,Object> target, Map<String,Object> source) {
        if (!(target.get("box") instanceof JsonNode a) || !(source.get("box") instanceof JsonNode b)) return;
        double left = Math.min(a.path("x").asDouble(), b.path("x").asDouble());
        double top = Math.min(a.path("y").asDouble(), b.path("y").asDouble());
        double right = Math.max(a.path("x").asDouble() + a.path("width").asDouble(), b.path("x").asDouble() + b.path("width").asDouble());
        double bottom = Math.max(a.path("y").asDouble() + a.path("height").asDouble(), b.path("y").asDouble() + b.path("height").asDouble());
        ObjectNode union = json.createObjectNode().put("x", left).put("y", top).put("width", right-left).put("height", bottom-top);
        target.put("box", union);
    }
    private String normalize(String text) { return NORMALIZE.matcher(precheck.toSimplified(text).toLowerCase(Locale.ROOT)).replaceAll(""); }
    private String maxRisk(JsonNode findings) {
        int max = 0; String level = "无命中";
        for (JsonNode finding : findings) {
            String raw = finding.path("level").asText("");
            int rank = raw.contains("高") ? 3 : raw.contains("中") ? 2 : raw.contains("低") ? 1 : 0;
            if (rank > max) { max = rank; level = raw; }
        }
        return level;
    }
    private long whisperTime(JsonNode primary, JsonNode fallback) { if (primary.isNumber()) return primary.asLong(); if (fallback.isNumber()) return Math.round(fallback.asDouble() * 1000); return 0; }
    private long elapsed(long start) { return (System.nanoTime() - start) / 1_000_000L; }
    private String run(List<String> command, Duration timeout) throws Exception {
        Process p = new ProcessBuilder(command).redirectErrorStream(true).start();
        var outputFuture = java.util.concurrent.CompletableFuture.supplyAsync(() -> {
            try (var input = p.getInputStream()) { return input.readAllBytes(); }
            catch (IOException e) { throw new java.util.concurrent.CompletionException(e); }
        });
        if (!p.waitFor(timeout.toMillis(), TimeUnit.MILLISECONDS)) {
            p.destroyForcibly();
            outputFuture.cancel(true);
            throw new IOException("本机分析步骤超时，请缩短视频或降低抽帧频率后重试。");
        }
        String output = new String(outputFuture.get(10, TimeUnit.SECONDS), java.nio.charset.StandardCharsets.UTF_8);
        if (p.exitValue() != 0) throw new IOException(output.length() > 500 ? output.substring(output.length()-500) : output);
        return output;
    }
    private static final class FileBackedMultipartFile implements MultipartFile {
        private final String filename; private final Path path;
        private FileBackedMultipartFile(String filename, Path path) { this.filename=filename; this.path=path; }
        @Override public String getName() { return "file"; }
        @Override public String getOriginalFilename() { return filename; }
        @Override public String getContentType() { return "video/mp4"; }
        @Override public boolean isEmpty() { try { return Files.size(path)==0; } catch(IOException ex) { return true; } }
        @Override public long getSize() { try { return Files.size(path); } catch(IOException ex) { return 0; } }
        @Override public byte[] getBytes() throws IOException { return Files.readAllBytes(path); }
        @Override public InputStream getInputStream() throws IOException { return Files.newInputStream(path); }
        @Override public void transferTo(java.io.File destination) throws IOException { Files.copy(path,destination.toPath(),StandardCopyOption.REPLACE_EXISTING); }
    }
    private void deleteTree(Path dir) { if (dir == null) return; try (Stream<Path> paths = Files.walk(dir)) { paths.sorted(Comparator.reverseOrder()).forEach(p -> { try { Files.deleteIfExists(p); } catch (IOException ignored) { } }); } catch (IOException ignored) { } }
}
