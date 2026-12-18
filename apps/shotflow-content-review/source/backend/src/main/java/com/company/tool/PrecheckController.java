package com.company.tool;

import com.fasterxml.jackson.databind.node.ObjectNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;

@RestController
public class PrecheckController {
    private final PrecheckService precheck; private final RuleLibrary library; private final AuditStore audit;
    public PrecheckController(PrecheckService precheck,RuleLibrary library,AuditStore audit) { this.precheck=precheck;this.library=library;this.audit=audit; }
    @GetMapping("/api/tools/rules") public ObjectNode rules() { return library.read(); }
    @GetMapping("/api/admin/rules/history") public ArrayNode history() { return library.history(); }
    @GetMapping("/api/tools/samples") public Object samples() { return precheck.samples(); }
    @PostMapping("/api/tools/precheck") public ObjectNode analyze(@Valid @RequestBody TextRequest request, @RequestParam(defaultValue="true") boolean includeTestRules) { return precheck.analyze(request.text(),includeTestRules); }
    @PostMapping("/api/admin/rules") @ResponseStatus(HttpStatus.CREATED)
    public Map<String,String> saveRule(@RequestBody ObjectNode rule,Authentication auth) {
        ObjectNode saved=library.saveRule(rule,auth.getName()); audit.record(auth.getName(),"RULE_LIBRARY_UPDATE","SUCCESS");
        return Map.of("version",saved.path("version").asText(),"message","规则已保存，版本历史已记录。");
    }
    @GetMapping("/api/admin/rules/export")
    public ResponseEntity<String> exportRulesCsv() {
        return ResponseEntity.ok().contentType(MediaType.parseMediaType("text/csv;charset=UTF-8"))
            .header(HttpHeaders.CONTENT_DISPOSITION,"attachment; filename=rules.csv").body(library.exportCsv());
    }
    @PostMapping(value="/api/admin/rules/import",consumes=MediaType.MULTIPART_FORM_DATA_VALUE)
    public Map<String,String> importRulesCsv(@RequestParam("file") MultipartFile file,Authentication auth) throws Exception {
        if(file.isEmpty()||file.getSize()>2_000_000) throw new IllegalArgumentException("请选择不超过 2MB 的 CSV 文件。");
        var saved=library.importCsv(new String(file.getBytes(),java.nio.charset.StandardCharsets.UTF_8),auth.getName());
        audit.record(auth.getName(),"RULE_LIBRARY_CSV_IMPORT","SUCCESS");
        return Map.of("version",saved.path("version").asText(),"message","CSV 规则已校验并批量导入，版本快照已记录。");
    }
    @PostMapping("/api/tools/export-record") public Map<String,String> recordExport(@Valid @RequestBody ExportRequest request,Authentication auth) {
        ObjectNode rules=library.read();
        if (!rules.path("version").asText().equals(request.ruleVersion())) throw new ResponseStatusException(HttpStatus.CONFLICT,"规则版本已更新，请重新预审和复查后再导出。");
        Map<String,Object> entry=new LinkedHashMap<>(); entry.put("exportedAt",Instant.now().toString());
        entry.put("actor",auth.getName()); entry.put("inputAt",request.inputAt()); entry.put("ruleVersion",rules.path("version").asText());
        entry.put("inputSource",request.inputSource()); entry.put("toolVersion","0.1.0"); entry.put("workflowVersion","rule-template-v3"); entry.put("model","未调用模型"); entry.put("promptVersion","不适用（本地规则模板）");
        entry.put("method",request.method()); entry.put("initialHitCount",request.initialHitCount()); entry.put("selfCheckCount",request.selfCheckCount());
        entry.put("resolvedCount",request.resolvedCount()); entry.put("remainingCount",request.remainingCount()); entry.put("addedCount",request.addedCount()); entry.put("decisions",request.decisions());
        library.recordExport(entry); audit.record(auth.getName(),"REVIEWED_COPY_EXPORT","SUCCESS");
        return Map.of("exportedAt",entry.get("exportedAt").toString(),"ruleVersion",entry.get("ruleVersion").toString());
    }
    public record TextRequest(@NotBlank @Size(max=10000,message="文案最多 10000 个字符") String text) { }
    public record ExportRequest(@NotBlank @Size(max=60) String method,@NotBlank @Size(max=40) String inputAt,@NotBlank @Size(max=80) String inputSource,@NotBlank @Size(max=60) String ruleVersion,@jakarta.validation.constraints.Min(0) int initialHitCount,@jakarta.validation.constraints.Min(0) int selfCheckCount,@jakarta.validation.constraints.Min(0) int resolvedCount,@jakarta.validation.constraints.Min(0) int remainingCount,@jakarta.validation.constraints.Min(0) int addedCount,@Size(max=200) java.util.List<String> decisions) { }
}
