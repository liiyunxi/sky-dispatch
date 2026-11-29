package com.skydispatch.repository;

import com.skydispatch.domain.entity.AuditLog;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.List;

/**
 * 审计日志仓储。
 *
 * <p>查询只有一条：按「用户/动作/结果」可空组合过滤 + 时间倒序分页。
 * 用一条 JPQL 而不是 Specification，是因为过滤维度就这三个，
 * 再引入 Specification 反而增加一个概念。
 */
@Repository
public interface AuditLogRepository extends JpaRepository<AuditLog, Long> {

    @Query("""
            select a from AuditLog a
            where (:username is null or a.username like concat('%', :username, '%'))
              and (:action is null or a.action like concat('%', :action, '%'))
              and (:success is null or a.success = :success)
            order by a.id desc
            """)
    Page<AuditLog> search(@Param("username") String username,
                          @Param("action") String action,
                          @Param("success") Boolean success,
                          Pageable pageable);

    /** 筛选下拉：出现过的动作（去重）。 */
    @Query("select distinct a.action from AuditLog a order by a.action")
    List<String> findDistinctActions();

    /** 筛选下拉：出现过的操作者（去重）。 */
    @Query("select distinct a.username from AuditLog a order by a.username")
    List<String> findDistinctUsernames();
}
