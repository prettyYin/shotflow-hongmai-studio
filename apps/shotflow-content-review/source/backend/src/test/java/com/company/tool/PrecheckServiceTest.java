package com.company.tool;

import static org.junit.jupiter.api.Assertions.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class PrecheckServiceTest {
    private final ObjectMapper json = new ObjectMapper();
    @TempDir Path temp;

    @Test void matchesMultipleRulesAndReportsSentencePosition() {
        RuleLibrary library = new RuleLibrary(json, temp.resolve("data").toString(), "../examples/rules.example.json");
        PrecheckService service = new PrecheckService(library, json, new RuleTemplateRewriteProvider(), "../examples/samples.example.json");
        var result = service.analyze("\u5148\u505a\u597d\u4fdd\u6e7f\u3002\u575a\u6301\u4f7f\u7528\uff0c\u4e00\u591c\u53d8\u767d\u3001100%\u6709\u6548\uff0c\u8fd8\u80fd\u795b\u6591\u3002");
        assertEquals(3, result.path("findings").size());
        boolean found = false;
        for (JsonNode finding : result.path("findings")) {
            if (finding.path("text").asText().equals("\u4e00\u591c\u53d8\u767d") && finding.path("sentence").asInt() == 2) found = true;
        }
        assertTrue(found);
        assertTrue(result.path("manualReviewRequired").asBoolean());
        assertTrue(result.path("notice").asText().contains("\u672a\u547d\u4e2d\u4e0d\u4ee3\u8868\u5408\u89c4"));
    }

    @Test void matchesSimplifiedRuleAgainstTraditionalWhisperText() {
        RuleLibrary library = new RuleLibrary(json, temp.resolve("traditional-data").toString(), "../examples/rules.example.json");
        var rule = json.createObjectNode().put("ruleId", "TEAM-TRAD").put("keyword", "\u8d1f\u7f6a\u611f")
                .put("category", "\u6f14\u793a\u89c4\u5219").put("level", "\u4e2d").put("reason", "\u6d4b\u8bd5\u7b80\u7e41\u5339\u914d")
                .put("replacement", "\u9700\u4eba\u5de5\u786e\u8ba4").put("enabled", true);
        library.saveRule(rule, "test-operator");
        PrecheckService service = new PrecheckService(library, json, new RuleTemplateRewriteProvider(), "../examples/samples.example.json");
        String original = "\u6211\u5141\u8a31\u81ea\u5df1\u6beb\u7121\u8ca0\u7f6a\u611f\u7684\u4f11\u606f";
        var result = service.analyze(original);
        assertEquals(1, result.path("findings").size());
        assertEquals("\u8ca0\u7f6a\u611f", result.path("findings").get(0).path("text").asText());
        assertEquals(original.indexOf("\u8ca0\u7f6a\u611f"), result.path("findings").get(0).path("start").asInt());
    }

    @Test void normalizesTraditionalFullWidthSpacesAndPunctuationForRuleMatching() {
        RuleLibrary library = new RuleLibrary(json, temp.resolve("normalize-data").toString(), "../examples/rules.example.json");
        var rule = json.createObjectNode().put("ruleId", "TEAM-NORM").put("keyword", "负罪感")
                .put("category", "演示规则").put("level", "中").put("reason", "归一化匹配验证")
                .put("replacement", "需人工判断").put("enabled", true);
        library.saveRule(rule, "test-operator");
        PrecheckService service = new PrecheckService(library, json, new RuleTemplateRewriteProvider(), "../examples/samples.example.json");
        for (String variant : new String[] {"负罪感", "負罪感", "负　罪感", "負－罪。感", "负！罪感"}) {
            var result = service.analyze("前缀" + variant + "后缀");
            assertEquals(1, result.path("findings").size(), "expected one normalized match for: " + variant);
            var finding = result.path("findings").get(0);
            assertEquals("TEAM-NORM", finding.path("ruleId").asText());
            assertEquals(2, finding.path("start").asInt());
            assertEquals(2 + variant.length(), finding.path("end").asInt());
            assertEquals(variant, finding.path("text").asText());
            assertEquals("local-normalize-v2", result.path("normalizationVersion").asText());
        }
    }

    @Test void ruleUpdateCreatesLocalVersionAndHistory() throws Exception {
        Path local = temp.resolve("local");
        RuleLibrary library = new RuleLibrary(json, local.toString(), "../examples/rules.example.json");
        var rule = json.createObjectNode().put("ruleId", "TEAM-001").put("keyword", "\u865a\u6784\u8bcd")
                .put("category", "\u6548\u679c\u627f\u8bfa").put("level", "\u4e2d").put("reason", "\u6f14\u793a\u539f\u56e0")
                .put("replacement", "\u5ba2\u89c2\u63cf\u8ff0").put("enabled", true);
        var saved = library.saveRule(rule, "test-operator");
        assertFalse(saved.path("version").asText().isBlank());
        assertEquals("TEAM-001", saved.path("rules").get(saved.path("rules").size()-1).path("ruleId").asText());
        var history = json.readTree(local.resolve("rule-versions.json").toFile());
        assertEquals(1, history.size());
        assertEquals("\u65b0\u589e", history.get(0).path("action").asText());
        assertEquals("test-operator", history.get(0).path("actor").asText());
    }

    @Test void regexRuleFindsTheMatchedPhraseAndRejectsInvalidPatterns() {
        RuleLibrary library = new RuleLibrary(json, temp.resolve("regex-data").toString(), "../examples/rules.example.json");
        var rule = json.createObjectNode().put("ruleId", "TEAM-REGEX").put("keyword", "(?:三天|马上)见效")
                .put("matchType", "regex").put("category", "效果承诺").put("level", "高")
                .put("reason", "演示用正则规则").put("replacement", "描述真实使用感受").put("enabled", true);
        library.saveRule(rule, "test-operator");
        PrecheckService service = new PrecheckService(library, json, new RuleTemplateRewriteProvider(), "../examples/samples.example.json");
        var result = service.analyze("这款产品三天见效，效果因人而异。");
        assertEquals(1, result.path("findings").size());
        assertEquals("三天见效", result.path("findings").get(0).path("text").asText());
        assertEquals(4, result.path("findings").get(0).path("start").asInt());

        var invalid = json.createObjectNode().put("ruleId", "TEAM-BAD").put("keyword", "(")
                .put("matchType", "regex").put("category", "效果承诺").put("level", "高")
                .put("reason", "演示").put("replacement", "客观描述");
        assertThrows(IllegalArgumentException.class, () -> library.saveRule(invalid, "test-operator"));
    }

    @Test void acceptanceSamplesCoverCleanMultiRiskAndStillRiskyRewrites() {
        RuleLibrary library = new RuleLibrary(json, temp.resolve("acceptance-data").toString(), "../examples/rules.example.json");
        PrecheckService service = new PrecheckService(library, json, new RuleTemplateRewriteProvider(), "../examples/samples.example.json");
        assertEquals(0, service.analyze("日常保湿，质地轻薄好推开，适合晨间护肤。").path("findings").size());
        var multiRisk = service.analyze("立刻见效，100%有效，还能祛斑。");
        assertEquals(3, multiRisk.path("findings").size());
        var repaired = service.analyze("日常护理肌肤，使用感受因人而异。");
        assertEquals(0, repaired.path("findings").size());
        assertEquals(1, service.analyze("日常护理肌肤，但100%有效。").path("findings").size());
    }

    @Test void testTaggedRulesCanBeExcludedWithoutChangingProductionRules() {
        RuleLibrary library = new RuleLibrary(json, temp.resolve("test-tag-data").toString(), "../examples/rules.example.json");
        var rule = json.createObjectNode().put("ruleId", "TEAM-TEST").put("keyword", "测试词")
                .put("category", "虚构测试").put("level", "中").put("reason", "仅用于界面测试")
                .put("replacement", "人工确认表达").put("enabled", true).put("testRule", true);
        library.saveRule(rule, "test-operator");
        PrecheckService service = new PrecheckService(library, json, new RuleTemplateRewriteProvider(), "../examples/samples.example.json");
        assertEquals(1, service.analyze("包含测试词", true).path("findings").size());
        assertEquals(0, service.analyze("包含测试词", false).path("findings").size());
    }

    @Test void exportHistoryStoresMetadataOnly() throws Exception {
        Path local = temp.resolve("private-data");
        RuleLibrary library = new RuleLibrary(json, local.toString(), "../examples/rules.example.json");
        library.recordExport(Map.of("inputSource", "paste", "ruleVersion", "sample-v1", "method", "local-template"));
        String history = Files.readString(local.resolve("review-exports.jsonl"));
        assertTrue(history.contains("inputSource"));
        assertFalse(history.contains("SHOULD_NOT_BE_PERSISTED"));
    }

    @Test void shipsExactlyTwentyRulesAndTenFictionalSamples() throws Exception {
        var rules = json.readTree(Path.of("../examples/rules.example.json").toFile());
        var samples = json.readTree(Path.of("../examples/samples.example.json").toFile());
        assertEquals(20, rules.path("rules").size());
        assertEquals(10, samples.path("samples").size());
        assertTrue(rules.path("label").asText().contains("\u793a\u4f8b\u89c4\u5219"));
    }
}
