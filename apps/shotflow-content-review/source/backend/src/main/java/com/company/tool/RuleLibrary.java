package com.company.tool;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import java.util.regex.PatternSyntaxException;

/** 本地规则文件；脚本正文不会写入规则文件或操作日志。 */
@Component
public class RuleLibrary {
    private final ObjectMapper json;
    private final Path dataDir, seedFile, rulesFile, historyFile;
    public RuleLibrary(ObjectMapper json, @Value("${app.data-dir:../.local/data}") String dataDir,
                       @Value("${app.seed-rules:examples/rules.example.json}") String seedFile) {
        this.json=json; this.dataDir=Path.of(dataDir).toAbsolutePath().normalize();
        this.seedFile=Path.of(seedFile).toAbsolutePath().normalize();
        this.rulesFile=this.dataDir.resolve("rules.json"); this.historyFile=this.dataDir.resolve("rule-versions.json");
    }
    public synchronized ObjectNode read() {
        try {
            Files.createDirectories(dataDir);
            if (!Files.exists(rulesFile)) {
                if (!Files.isRegularFile(seedFile)) throw new IllegalStateException("找不到随项目提供的示例规则文件。");
                Files.copy(seedFile,rulesFile);
            }
            return (ObjectNode)json.readTree(rulesFile.toFile());
        } catch(IOException|ClassCastException ex) { throw new IllegalStateException("读取本机规则库失败，请检查 .local/data/rules.json。",ex); }
    }
    public synchronized ObjectNode saveRule(ObjectNode incoming,String actor) {
        ObjectNode updated=validatedRule(incoming);
        String id=updated.path("ruleId").asText();
        ObjectNode current=read(); ArrayNode rules=(ArrayNode)current.withArray("rules");
        boolean replaced=false;
        for(int i=0;i<rules.size();i++) if(id.equals(rules.get(i).path("ruleId").asText())) {rules.set(i,updated);replaced=true;break;}
        if(!replaced) rules.add(updated);
        String version="本地-"+Instant.now().toString().replace(":","").replace("-","").substring(0,15);
        current.put("version",version).put("updatedAt",Instant.now().toString()); write(rulesFile,current);
        appendHistory(version,id,replaced?"更新":"新增",actor,current); return current;
    }
    public synchronized ObjectNode importCsv(String csv,String actor) {
        if(csv==null||csv.length()>2_000_000) throw new IllegalArgumentException("CSV 文件不能为空且不能超过 2MB。");
        List<List<String>> rows=parseCsv(csv.startsWith("\uFEFF")?csv.substring(1):csv);
        if(rows.size()<2) throw new IllegalArgumentException("CSV 需要包含字段标题和至少一条规则。");
        List<String> headers=rows.get(0).stream().map(s->s.trim()).toList();
        List<String> legacy=List.of("ruleId","keyword","matchType","category","level","reason","replacement","enabled");
        List<String> required=List.of("ruleId","keyword","matchType","category","level","reason","replacement","enabled","testRule");
        boolean hasTestTag=headers.equals(required);
        if(!hasTestTag&&!headers.equals(legacy)) throw new IllegalArgumentException("CSV 字段必须依次为：ruleId, keyword, matchType, category, level, reason, replacement, enabled, testRule（旧版 8 列也可导入）。");
        List<ObjectNode> imported=new ArrayList<>(); HashSet<String> ids=new HashSet<>();
        for(int row=1;row<rows.size();row++) {
            List<String> cells=rows.get(row);
            if(cells.size()==1&&cells.get(0).isBlank()) continue;
            if(cells.size()!=(hasTestTag?9:8)) throw new IllegalArgumentException("CSV 第 "+(row+1)+" 行字段数不正确。");
            ObjectNode incoming=json.createObjectNode();
            for(int col=0;col<7;col++) incoming.put(required.get(col),cells.get(col).trim());
            String enabled=cells.get(7).trim();
            if(!List.of("true","false","1","0","是","否").contains(enabled)) throw new IllegalArgumentException("CSV 第 "+(row+1)+" 行 enabled 只接受 true/false、1/0 或 是/否。");
            incoming.put("enabled",List.of("true","1","是").contains(enabled));
            String testTag=hasTestTag?cells.get(8).trim():"否";
            if(!List.of("true","false","1","0","是","否").contains(testTag)) throw new IllegalArgumentException("CSV 第 "+(row+1)+" 行 testRule 只接受 true/false、1/0 或 是/否。");
            incoming.put("testRule",List.of("true","1","是").contains(testTag));
            ObjectNode normalized=validatedRule(incoming); String id=normalized.path("ruleId").asText();
            if(!ids.add(id)) throw new IllegalArgumentException("CSV 中规则编号重复："+id);
            imported.add(normalized);
        }
        if(imported.isEmpty()) throw new IllegalArgumentException("CSV 中没有有效规则行。");
        ObjectNode current=read(); ArrayNode rules=(ArrayNode)current.withArray("rules");
        for(ObjectNode incoming:imported) {
            String id=incoming.path("ruleId").asText(); boolean replaced=false;
            for(int i=0;i<rules.size();i++) if(id.equals(rules.get(i).path("ruleId").asText())) {rules.set(i,incoming);replaced=true;break;}
            if(!replaced) rules.add(incoming);
        }
        String version="本地-"+Instant.now().toString().replace(":","").replace("-","").substring(0,15);
        current.put("version",version).put("updatedAt",Instant.now().toString()); write(rulesFile,current);
        appendHistory(version,"CSV_IMPORT","批量导入 "+imported.size()+" 条",actor,current); return current;
    }
    public synchronized String exportCsv() {
        ObjectNode current=read(); StringBuilder out=new StringBuilder("\uFEFFruleId,keyword,matchType,category,level,reason,replacement,enabled,testRule\r\n");
        for(com.fasterxml.jackson.databind.JsonNode rule:current.path("rules")) {
            String[] cells={rule.path("ruleId").asText(),rule.path("keyword").asText(),rule.path("matchType").asText("keyword"),rule.path("category").asText(),rule.path("level").asText(),rule.path("reason").asText(),rule.path("replacement").asText(),Boolean.toString(rule.path("enabled").asBoolean(true)),Boolean.toString(rule.path("testRule").asBoolean(false))};
            for(int i=0;i<cells.length;i++){if(i>0)out.append(',');out.append(csvCell(cells[i]));} out.append("\r\n");
        }
        return out.toString();
    }
    private ObjectNode validatedRule(ObjectNode incoming) {
        String id=incoming.path("ruleId").asText("").trim(), keyword=incoming.path("keyword").asText("").trim();
        String matchType=incoming.path("matchType").asText("keyword").trim();
        String category=incoming.path("category").asText("").trim(), level=incoming.path("level").asText("").trim();
        String reason=incoming.path("reason").asText("").trim(), replacement=incoming.path("replacement").asText("").trim();
        if(!id.matches("[A-Za-z0-9_-]{3,40}")||keyword.isEmpty()||keyword.length()>100||!java.util.Set.of("keyword","regex").contains(matchType)||category.isEmpty()||category.length()>60
            ||reason.isEmpty()||reason.length()>300||replacement.isEmpty()||replacement.length()>200||!java.util.Set.of("高","中","低").contains(level))
            throw new IllegalArgumentException("规则信息不完整或长度不符合要求。请填写规则编号、匹配内容、匹配方式、类别、风险等级、原因和建议表述。");
        if("regex".equals(matchType)) try { Pattern.compile(keyword); }
        catch(PatternSyntaxException ex) { throw new IllegalArgumentException("正则表达式格式不正确，请检查括号、方括号或转义符。",ex); }
        return json.createObjectNode().put("ruleId",id).put("keyword",keyword).put("matchType",matchType).put("category",category).put("level",level)
            .put("reason",reason).put("replacement",replacement).put("enabled",incoming.path("enabled").asBoolean(true)).put("testRule",incoming.path("testRule").asBoolean(false));
    }
    private String csvCell(String value) { return "\""+value.replace("\"","\"\"")+"\""; }
    private List<List<String>> parseCsv(String input) {
        List<List<String>> rows=new ArrayList<>(); List<String> row=new ArrayList<>(); StringBuilder cell=new StringBuilder(); boolean quoted=false;
        for(int i=0;i<input.length();i++) { char c=input.charAt(i);
            if(quoted) { if(c=='"'&&i+1<input.length()&&input.charAt(i+1)=='"'){cell.append('"');i++;} else if(c=='"')quoted=false; else cell.append(c); }
            else if(c=='"'&&cell.length()==0)quoted=true;
            else if(c==','){row.add(cell.toString());cell.setLength(0);}
            else if(c=='\r'||c=='\n'){if(c=='\r'&&i+1<input.length()&&input.charAt(i+1)=='\n')i++;row.add(cell.toString());cell.setLength(0);rows.add(row);row=new ArrayList<>();}
            else cell.append(c);
        }
        if(quoted) throw new IllegalArgumentException("CSV 引号没有成对闭合。");
        if(cell.length()>0||!row.isEmpty()){row.add(cell.toString());rows.add(row);} return rows;
    }
    public synchronized ArrayNode history() {
        try {
            Files.createDirectories(dataDir);
            return Files.exists(historyFile) ? (ArrayNode)json.readTree(historyFile.toFile()) : json.createArrayNode();
        } catch (IOException | ClassCastException ex) { throw new IllegalStateException("读取规则版本历史失败。", ex); }
    }
    public synchronized void recordExport(Map<String,Object> metadata) {
        try { Files.createDirectories(dataDir); Files.writeString(dataDir.resolve("review-exports.jsonl"),json.writeValueAsString(metadata)+System.lineSeparator(),
            java.nio.file.StandardOpenOption.CREATE,java.nio.file.StandardOpenOption.APPEND); }
        catch(IOException ex) { throw new IllegalStateException("导出记录写入失败，请重试。",ex); }
    }
    private void appendHistory(String version,String id,String action,String actor,ObjectNode snapshot) {
        try { ArrayNode history=Files.exists(historyFile)?(ArrayNode)json.readTree(historyFile.toFile()):json.createArrayNode();
            history.add(json.createObjectNode().put("version",version).put("updatedAt",Instant.now().toString()).put("ruleId",id)
                .put("action",action).put("actor",actor).set("snapshot",snapshot.deepCopy())); write(historyFile,history); }
        catch(IOException ex) { throw new IllegalStateException("规则历史保存失败。",ex); }
    }
    private void write(Path path,com.fasterxml.jackson.databind.JsonNode value) {
        try { json.writerWithDefaultPrettyPrinter().writeValue(path.toFile(),value); }
        catch(IOException ex) { throw new IllegalStateException("本机文件保存失败。",ex); }
    }
}
