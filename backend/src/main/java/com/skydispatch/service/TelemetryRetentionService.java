package com.skydispatch.service;

import com.skydispatch.repository.TelemetryRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Duration;
import java.time.Instant;

/**
 * 遥测保留策略：遥测是写多读少的时序数据，如果不清理会无限增长。
 *
 * <p>默认保留 7 天（{@code sky.telemetry.retention-days}），每天凌晨清理一次；
 * 设为 0 或负数表示关闭清理（本地调试想保留全部数据时使用）。
 * 删除走 {@code ts} 上的 BRIN 索引，不会全表扫。
 */
@Service
public class TelemetryRetentionService {

    private static final Logger log = LoggerFactory.getLogger(TelemetryRetentionService.class);

    private final TelemetryRepository telemetryRepository;
    private final int retentionDays;

    public TelemetryRetentionService(TelemetryRepository telemetryRepository,
                                     @Value("${sky.telemetry.retention-days:7}") int retentionDays) {
        this.telemetryRepository = telemetryRepository;
        this.retentionDays = retentionDays;
    }

    @Scheduled(cron = "0 17 3 * * *")
    @Transactional
    public void purgeExpired() {
        if (retentionDays <= 0) {
            return;
        }
        Instant cutoff = Instant.now().minus(Duration.ofDays(retentionDays));
        int deleted = telemetryRepository.deleteByTsBefore(cutoff);
        if (deleted > 0) {
            log.info("遥测保留清理完成：删除 {} 条早于 {} 的记录（保留 {} 天）",
                    deleted, cutoff, retentionDays);
        }
    }
}
