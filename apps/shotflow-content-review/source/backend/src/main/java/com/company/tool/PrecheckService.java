package com.company.tool;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Locale;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.regex.PatternSyntaxException;

@Component
public class PrecheckService {
    private static final Map<Integer, Integer> TRADITIONAL_TO_SIMPLIFIED = Map.ofEntries(
        Map.entry((int)'負', (int)'负'), Map.entry((int)'說', (int)'说'), Map.entry((int)'療', (int)'疗'),
        Map.entry((int)'醫', (int)'医'), Map.entry((int)'藥', (int)'药'), Map.entry((int)'證', (int)'证'),
        Map.entry((int)'過', (int)'过'), Map.entry((int)'為', (int)'为'), Map.entry((int)'後', (int)'后'),
        Map.entry((int)'變', (int)'变'), Map.entry((int)'強', (int)'强'), Map.entry((int)'對', (int)'对'),
        Map.entry((int)'無', (int)'无'), Map.entry((int)'號', (int)'号'), Map.entry((int)'極', (int)'极'),
        Map.entry((int)'優', (int)'优'), Map.entry((int)'質', (int)'质'), Map.entry((int)'讓', (int)'让'),
        Map.entry((int)'現', (int)'现'), Map.entry((int)'實', (int)'实'), Map.entry((int)'標', (int)'标'),
        Map.entry((int)'準', (int)'准'), Map.entry((int)'應', (int)'应'), Map.entry((int)'聲', (int)'声'),
        Map.entry((int)'體', (int)'体'), Map.entry((int)'臉', (int)'脸'), Map.entry((int)'膚', (int)'肤'),
        Map.entry((int)'潔', (int)'洁'), Map.entry((int)'會', (int)'会'), Map.entry((int)'產', (int)'产'),
        Map.entry((int)'們', (int)'们'), Map.entry((int)'個', (int)'个'), Map.entry((int)'國', (int)'国'),
        Map.entry((int)'這', (int)'这'), Map.entry((int)'樣', (int)'样'), Map.entry((int)'選', (int)'选'),
        Map.entry((int)'擇', (int)'择'), Map.entry((int)'開', (int)'开'), Map.entry((int)'關', (int)'关'),
        Map.entry((int)'從', (int)'从'), Map.entry((int)'認', (int)'认'), Map.entry((int)'數', (int)'数'),
        Map.entry((int)'據', (int)'据'), Map.entry((int)'時', (int)'时'), Map.entry((int)'間', (int)'间'),
        Map.entry((int)'點', (int)'点'), Map.entry((int)'擊', (int)'击'), Map.entry((int)'將', (int)'将'),
        Map.entry((int)'錄', (int)'录'), Map.entry((int)'製', (int)'制'), Map.entry((int)'發', (int)'发'),
        Map.entry((int)'與', (int)'与'), Map.entry((int)'還', (int)'还'), Map.entry((int)'斷', (int)'断'),
        Map.entry((int)'線', (int)'线'), Map.entry((int)'風', (int)'风'), Map.entry((int)'險', (int)'险'),
        Map.entry((int)'類', (int)'类'), Map.entry((int)'別', (int)'别'), Map.entry((int)'學', (int)'学'),
        Map.entry((int)'習', (int)'习'), Map.entry((int)'機', (int)'机'), Map.entry((int)'構', (int)'构'),
        Map.entry((int)'網', (int)'网'), Map.entry((int)'絡', (int)'络'), Map.entry((int)'請', (int)'请'),
        Map.entry((int)'檢', (int)'检'), Map.entry((int)'測', (int)'测'), Map.entry((int)'處', (int)'处')
    );
    private final RuleLibrary library; private final ObjectMapper json; private final RewriteProvider rewrite;
    private final Path samplesFile;
    public PrecheckService(RuleLibrary library,ObjectMapper json,RewriteProvider rewrite,@Value("${app.samples:examples/samples.example.json}") String samples) {
        this.library=library; this.json=json; this.rewrite=rewrite; this.samplesFile=Path.of(samples).toAbsolutePath().normalize();
    }
    public ObjectNode analyze(String text) {
        return analyze(text, true);
    }
    public ObjectNode analyze(String text, boolean includeTestRules) {
        ObjectNode result=json.createObjectNode(); ObjectNode rules=library.read(); ArrayNode findings=result.putArray("findings");
        ArrayNode active=(ArrayNode)rules.path("rules");
        for(JsonNode rule:active) {
            if(!rule.path("enabled").asBoolean(true) || (!includeTestRules && rule.path("testRule").asBoolean(false))) continue;
            String keyword=rule.path("keyword").asText(""); if(keyword.isBlank()) continue;
            String matchType=rule.path("matchType").asText("keyword");
            boolean compact = !"regex".equals(matchType);
            Normalized comparableText = normalizeForMatch(text, compact);
            String comparableKeyword = normalizeForMatch(keyword, compact).value();
            if (comparableKeyword.isEmpty()) continue;
            if("regex".equals(matchType)) {
                Matcher matcher=Pattern.compile(comparableKeyword).matcher(comparableText.value());
                while(matcher.find() && findings.size()<500) {
                    if(matcher.start()==matcher.end()) continue;
                    addFinding(findings,rule,text,comparableText.originalStart(matcher.start()),comparableText.originalEnd(matcher.end()));
                }
            } else {
                int from=0;
                while((from=comparableText.value().indexOf(comparableKeyword,from))>=0 && findings.size()<500) {
                    int end=from+comparableKeyword.length();
                    addFinding(findings,rule,text,comparableText.originalStart(from),comparableText.originalEnd(end));
                    from=end;
                }
            }
        }
        result.put("ruleVersion",rules.path("version").asText("未标记版本"));
        result.put("rulesLabel",rules.path("label").asText(""));
        result.put("testRulesIncluded",includeTestRules);
        result.put("normalizationVersion","local-normalize-v2");
        result.put("notice","仅检查当前本地规则库的文字命中；未命中不代表合规。所有结果均需人工判断与复核。");
        result.put("manualReviewRequired",true); return result;
    }
    String toSimplified(String value) {
        StringBuilder normalized = new StringBuilder(value.length());
        value.codePoints().forEach(codePoint -> normalized.appendCodePoint(foldWidth(TRADITIONAL_TO_SIMPLIFIED.getOrDefault(codePoint, codePoint))));
        return normalized.toString();
    }
    private Normalized normalizeForMatch(String text, boolean compact) {
        StringBuilder value = new StringBuilder(text.length());
        List<Integer> starts = new ArrayList<>(), ends = new ArrayList<>();
        for (int offset = 0; offset < text.length();) {
            int codePoint = text.codePointAt(offset), charCount = Character.charCount(codePoint);
            int folded = foldWidth(TRADITIONAL_TO_SIMPLIFIED.getOrDefault(codePoint, codePoint));
            boolean separator = compact && (Character.isWhitespace(folded) || isPunctuation(folded) || folded == 0x200B);
            if (!separator) {
                String lowered = new String(Character.toChars(folded)).toLowerCase(Locale.ROOT);
                value.append(lowered);
                for (int i = 0; i < lowered.length(); i++) { starts.add(offset); ends.add(offset + charCount); }
            }
            offset += charCount;
        }
        return new Normalized(value.toString(), starts.stream().mapToInt(Integer::intValue).toArray(), ends.stream().mapToInt(Integer::intValue).toArray());
    }
    private int foldWidth(int codePoint) {
        if (codePoint == 0x3000) return ' ';
        if (codePoint >= 0xFF01 && codePoint <= 0xFF5E) return codePoint - 0xFEE0;
        return codePoint;
    }
    private boolean isPunctuation(int codePoint) {
        int type = Character.getType(codePoint);
        return type == Character.CONNECTOR_PUNCTUATION || type == Character.DASH_PUNCTUATION
            || type == Character.START_PUNCTUATION || type == Character.END_PUNCTUATION
            || type == Character.INITIAL_QUOTE_PUNCTUATION || type == Character.FINAL_QUOTE_PUNCTUATION
            || type == Character.OTHER_PUNCTUATION;
    }
    private record Normalized(String value, int[] starts, int[] ends) {
        int originalStart(int normalizedStart) { return starts[normalizedStart]; }
        int originalEnd(int normalizedEnd) { return ends[normalizedEnd - 1]; }
    }
    private void addFinding(ArrayNode findings,JsonNode rule,String text,int start,int end) {
        int sentence=1;
        for(int i=0;i<start;i++) if("。！？!?\n".indexOf(text.charAt(i))>=0) sentence++;
        String matched=text.substring(start,end);
        RewriteProvider.Suggestion suggestion=rewrite.suggest(matched,rule);
        ObjectNode item=findings.addObject(); item.put("ruleId",rule.path("ruleId").asText());
        item.put("text",matched); item.put("start",start); item.put("end",end); item.put("sentence",sentence);
        item.put("category",rule.path("category").asText()); item.put("level",rule.path("level").asText());
        item.put("reason",rule.path("reason").asText()); item.put("replacement",suggestion.primary());
        item.put("alternative",suggestion.alternative()); item.put("basis",suggestion.basis());
    }
    public JsonNode samples() {
        try { return json.readTree(samplesFile.toFile()); }
        catch(IOException ex) { throw new IllegalStateException("读取虚构演示文案失败。",ex); }
    }
}
