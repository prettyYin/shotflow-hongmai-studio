package com.company.tool;

import com.fasterxml.jackson.databind.JsonNode;
import org.springframework.stereotype.Component;

/** 默认的本地确定性模板，不调用外部服务。 */
@Component
public class RuleTemplateRewriteProvider implements RewriteProvider {
    @Override public Suggestion suggest(String matchedText, JsonNode rule) {
        String id=rule.path("ruleId").asText();
        String primary=rule.path("replacement").asText();
        String category=rule.path("category").asText("");
        String alternative;
        if (category.contains("医疗")) {
            alternative="删除治疗、治愈或疾病改善结论；只有在产品备案和证据支持时，才按对应功效范围客观描述，否则改写为质地或使用方法。";
        } else if (category.contains("绝对")) {
            alternative="删除保证、唯一或覆盖所有人的说法；只保留可核实的产品信息，无法举证时删去该句。";
        } else if (category.contains("效果") || category.contains("夸大")) {
            alternative="删除确定性结果和时间承诺；如有适用证据，补充真实测试条件后谨慎描述，否则改为成分、用法或肤感等可核实信息。";
        } else if (category.contains("对比")) {
            alternative="删除未经验证的竞品或效果对比；只有具备可比条件和记录证据时再呈现对比，否则改为本品可核实的客观信息。";
        } else {
            alternative="删除无法核实的结论，改用有依据的产品信息、使用方法或肤感描述；依据不足时保留提示并交由人工判断。";
        }
        String basis="依据本地规则 " + id + "；建议仅供编辑参考，需结合产品备案信息、证据和具体语境人工判断。";
        return new Suggestion(primary,alternative,basis);
    }
}
