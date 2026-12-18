package com.company.tool;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class RuleLibraryCsvTest {
    @TempDir Path temp;
    private final ObjectMapper json = new ObjectMapper();

    @Test void importsAndExportsCsvWithQuotedCommaAndCreatesVersion() {
        RuleLibrary library = new RuleLibrary(json, temp.resolve("data").toString(), "../examples/rules.example.json");
        String csv = "ruleId,keyword,matchType,category,level,reason,replacement,enabled\r\n"
            + "TEAM-CSV,负罪感,keyword,示例分类,中,\"contains, comma\",需人工判断,true\r\n";
        var imported = library.importCsv(csv, "test-operator");
        assertEquals(1, imported.path("rules").findValuesAsText("ruleId").stream().filter("TEAM-CSV"::equals).count());
        assertTrue(imported.path("version").asText().startsWith("本地-"));
        assertTrue(library.exportCsv().contains("TEAM-CSV"));
        assertTrue(library.history().get(library.history().size()-1).path("action").asText().contains("导入"));
    }

    @Test void invalidCsvDoesNotPartiallyReplaceCurrentRules() {
        RuleLibrary library = new RuleLibrary(json, temp.resolve("data").toString(), "../examples/rules.example.json");
        String originalVersion = library.read().path("version").asText();
        String invalid = "ruleId,keyword,matchType,category,level,reason,replacement,enabled\n"
            + "TEAM-OK,first,keyword,示例,低,valid,replace,true\n"
            + "TEAM-BAD,second,keyword,示例,wrong,invalid,replace,true\n";
        assertThrows(IllegalArgumentException.class, () -> library.importCsv(invalid, "test-operator"));
        assertEquals(originalVersion, library.read().path("version").asText());
        assertEquals(0, library.read().path("rules").findValuesAsText("ruleId").stream().filter(x -> x.startsWith("TEAM-")).count());
    }

    @Test void importsAndExportsTestRuleTag() {
        RuleLibrary library = new RuleLibrary(json, temp.resolve("test-tag-data").toString(), "../examples/rules.example.json");
        String csv = "ruleId,keyword,matchType,category,level,reason,replacement,enabled,testRule\r\n"
            + "TEAM-TEST,测试词,keyword,测试类别,中,仅做测试,需人工判断,true,true\r\n";
        var imported = library.importCsv(csv, "test-operator");
        var testRule = imported.path("rules").findValuesAsText("ruleId").stream().filter("TEAM-TEST"::equals).findFirst();
        assertTrue(testRule.isPresent());
        assertTrue(imported.path("rules").findValuesAsText("testRule").contains("true"));
        assertTrue(library.exportCsv().startsWith("\uFEFFruleId,keyword,matchType,category,level,reason,replacement,enabled,testRule"));
    }
}
