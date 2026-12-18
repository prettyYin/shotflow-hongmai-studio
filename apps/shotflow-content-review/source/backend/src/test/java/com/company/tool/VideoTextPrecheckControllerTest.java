package com.company.tool;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import java.nio.file.Path;

class VideoTextPrecheckControllerTest {
    @TempDir Path temp;

    @Test void mergesAdjacentDuplicateOcrWithoutRemovingVoiceEvents() {
        ObjectMapper json = new ObjectMapper();
        RuleLibrary library = new RuleLibrary(json, temp.resolve("data").toString(), "../examples/rules.example.json");
        PrecheckService service = new PrecheckService(library, json, new RuleTemplateRewriteProvider(), "../examples/samples.example.json");
        VideoTextPrecheckController controller = new VideoTextPrecheckController(json, service);

        List<Map<String,Object>> events = new ArrayList<>();
        events.add(event("onscreen_text", "\u8d1f\u7f6a\u611f", 0, 500, 0.99));
        events.get(0).put("sourceFrameIndices", new ArrayList<>(List.of(1)));
        events.get(0).put("sourceFrameTimesMs", new ArrayList<>(List.of(0L)));
        events.add(event("voice", "\u6211\u5141\u8bb8\u4f11\u606f", 100, 450, null));
        events.add(event("onscreen_text", "\u8d1f\u7f6a\u611f", 500, 1000, 0.95));
        events.get(2).put("sourceFrameIndices", new ArrayList<>(List.of(2)));
        events.get(2).put("sourceFrameTimesMs", new ArrayList<>(List.of(500L)));

        controller.mergeAdjacentOcrEvents(events, 125);

        assertEquals(2, events.size());
        Map<String,Object> merged = events.stream().filter(e -> "onscreen_text".equals(e.get("sourceLayer"))).findFirst().orElseThrow();
        assertEquals(0L, merged.get("startMs"));
        assertEquals(1000L, merged.get("endMs"));
        assertEquals(2, merged.get("mergedFrames"));
        assertEquals(List.of(1, 2), merged.get("sourceFrameIndices"));
        assertEquals(List.of(0L, 500L), merged.get("sourceFrameTimesMs"));
        assertEquals(0.95, ((Number)merged.get("confidence")).doubleValue(), 0.0001);
        assertEquals(1L, events.stream().filter(e -> "voice".equals(e.get("sourceLayer"))).count());
    }

    @Test void associatesMatchingVoiceAndOnscreenTextAndChecksAvOffset() throws Exception {
        ObjectMapper json = new ObjectMapper();
        RuleLibrary library = new RuleLibrary(json, temp.resolve("data-group").toString(), "../examples/rules.example.json");
        PrecheckService service = new PrecheckService(library, json, new RuleTemplateRewriteProvider(), "../examples/samples.example.json");
        VideoTextPrecheckController controller = new VideoTextPrecheckController(json, service);
        List<Map<String,Object>> events = new ArrayList<>();
        events.add(event("voice", "負罪感", 1000, 2000, null));
        events.add(event("onscreen_text", "负罪感！", 1100, 2100, 0.98));
        controller.associateExactMatches(events);
        assertNotNull(events.get(0).get("groupId"));
        assertEquals(events.get(0).get("groupId"), events.get(1).get("groupId"));

        var inThreshold = controller.checkAvOffset(json.readTree("{\"streams\":[{\"codec_type\":\"video\",\"start_time\":0.0,\"duration\":10.0},{\"codec_type\":\"audio\",\"start_time\":0.4,\"duration\":10.2}]}"), true);
        assertEquals(400L, inThreshold.get("maxOffsetMs"));
        assertFalse((Boolean)inThreshold.get("manualReviewRequired"));
        var overThreshold = controller.checkAvOffset(json.readTree("{\"streams\":[{\"codec_type\":\"video\",\"start_time\":0.0,\"duration\":10.0},{\"codec_type\":\"audio\",\"start_time\":0.8,\"duration\":10.0}]}"), true);
        assertTrue((Boolean)overThreshold.get("manualReviewRequired"));
    }

    private Map<String,Object> event(String layer, String text, long from, long to, Double confidence) {
        Map<String,Object> event = new LinkedHashMap<>();
        event.put("sourceLayer", layer); event.put("text", text); event.put("startMs", from); event.put("endMs", to);
        event.put("confidence", confidence); event.put("findings", "[]");
        return event;
    }
}
