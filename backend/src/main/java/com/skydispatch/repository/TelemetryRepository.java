package com.skydispatch.repository;

import com.skydispatch.domain.entity.Telemetry;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.List;

/**
 * 遥测仓储：服务于「实时监控 / 轨迹回放 / 仿真遥测推送」模块。
 *
 * <p>这张表数据量最大，因此只提供两条必要查询，且都带 limit 语义：
 * 回放按 taskId 顺序取全量，实时看板只取最近 200 条，避免一次拉爆内存。
 */
@Repository
public interface TelemetryRepository extends JpaRepository<Telemetry, Long> {

    /** 按任务取轨迹，按主键升序（追加型时序表里 id 顺序等价于写入顺序）。 */
    List<Telemetry> findByTaskIdOrderByIdAsc(Long taskId);

    /** 取某次仿真运行最新的 200 条遥测，供前端实时刷新。 */
    List<Telemetry> findTop200ByRunIdOrderByIdDesc(Long runId);

    /** 保留策略：删除早于 cutoff 的遥测，返回删除行数（依赖 ts 上的 BRIN 索引）。 */
    int deleteByTsBefore(Instant cutoff);

    /**
     * 导出用游标分页：某任务、{@code id > lastId}、按 id 升序。
     *
     * <p>遥测是最大的表，导出必须边查边写；一次 {@code findByTaskIdOrderByIdAsc}
     * 会把整条轨迹读进内存，长航程任务很容易把堆撑满。
     */
    org.springframework.data.domain.Slice<Telemetry> findByTaskIdAndIdGreaterThanOrderByIdAsc(
            Long taskId, Long id, org.springframework.data.domain.Pageable pageable);
}
