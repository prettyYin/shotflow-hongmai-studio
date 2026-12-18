package com.company.tool;

import com.fasterxml.jackson.databind.JsonNode;

/** 改写建议的独立接口。当前实现只在本地运行；此接口没有网络或模型客户端。 */
public interface RewriteProvider {
    Suggestion suggest(String matchedText, JsonNode rule);
    record Suggestion(String primary, String alternative, String basis) { }
}
