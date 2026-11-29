package com.skydispatch.web;

import com.skydispatch.service.ReportService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

import java.nio.charset.StandardCharsets;

/**
 * 报表导出接口（CSV，流式）。
 *
 * <p>这几个接口<b>不套 {@code ApiResponse}</b>，而是直接返回文件字节流 —— 这是特例。
 * 判断标准很简单：给程序调用的接口用统一包装，给"人下载文件"用的接口返回原生格式。
 *
 * <p>为什么用 {@link StreamingResponseBody}：
 * 原来的实现把整张表拼成 String 再一次性写出，数据量大时内存直接翻倍。
 * 流式响应让 Service 边查边写，浏览器边收边存，服务端内存占用恒定。
 *
 * <p>文件名放在 {@code Content-Disposition} 里；CSV 自带 UTF-8 BOM，Excel 打开不乱码。
 */
@RestController
@RequestMapping("/api/v1/reports")
@Tag(name = "报表导出", description = "遥测轨迹、事件时间线、任务清单的 CSV 导出（流式）")
public class ReportController {

    private static final MediaType CSV_UTF8 = new MediaType("text", "csv", StandardCharsets.UTF_8);

    private final ReportService reportService;

    public ReportController(ReportService reportService) {
        this.reportService = reportService;
    }

    @GetMapping("/tasks/{taskId}/telemetry.csv")
    @Operation(summary = "导出任务遥测 CSV", description = "逐点经纬度、电量、进度，可直接用于画飞行轨迹图")
    public ResponseEntity<StreamingResponseBody> telemetryCsv(@PathVariable Long taskId) {
        return csv(output -> reportService.writeTelemetryCsv(taskId, output),
                "telemetry-task-" + taskId + ".csv");
    }

    @GetMapping("/events.csv")
    @Operation(summary = "导出事件时间线 CSV", description = "传 taskId 只导该任务，不传则导最近 200 条")
    public ResponseEntity<StreamingResponseBody> eventsCsv(@RequestParam(required = false) Long taskId) {
        return csv(output -> reportService.writeEventsCsv(taskId, output),
                "events" + (taskId == null ? "" : "-task-" + taskId) + ".csv");
    }

    @GetMapping("/tasks.csv")
    @Operation(summary = "导出任务清单 CSV", description = "含航程、能耗、电量、耗时，适合做策略效果对比")
    public ResponseEntity<StreamingResponseBody> tasksCsv() {
        return csv(reportService::writeTasksCsv, "tasks.csv");
    }

    /** 统一装配下载响应：文件名 + CSV 内容类型 + 流式写出口。 */
    private ResponseEntity<StreamingResponseBody> csv(CsvWriter writer, String filename) {
        StreamingResponseBody body = writer::write;
        return ResponseEntity.ok()
                .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"" + filename + "\"")
                .contentType(CSV_UTF8)
                .body(body);
    }

    /** 让调用处保持一行，同时允许抛 IOException。 */
    @FunctionalInterface
    private interface CsvWriter {
        void write(java.io.OutputStream output) throws java.io.IOException;
    }
}
