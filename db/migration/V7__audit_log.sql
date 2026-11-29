-- =============================================================================
--  V7：审计日志
--  为什么要单独一张表而不是复用 event_log？
--    event_log 记的是"业务/仿真发生了什么"（任务状态、冲突、改航），
--    审计日志记的是"谁通过接口改了什么"（操作者、角色、IP、路径、结果）。
--    两者生命周期与查询维度完全不同：事件随运行回放增长，审计按人/时间检索。
-- =============================================================================

CREATE TABLE IF NOT EXISTS audit_log (
    id            BIGSERIAL PRIMARY KEY,
    ts            TIMESTAMPTZ NOT NULL DEFAULT now(),
    username      VARCHAR(64)  NOT NULL,
    role          VARCHAR(16)  NOT NULL,
    action        VARCHAR(64)  NOT NULL,
    http_method   VARCHAR(10)  NOT NULL,
    path          VARCHAR(255) NOT NULL,
    target_type   VARCHAR(32),
    target_id     VARCHAR(64),
    summary       VARCHAR(500),
    detail        VARCHAR(4000),
    ip            VARCHAR(64),
    success       BOOLEAN      NOT NULL,
    duration_ms   BIGINT,
    error_message VARCHAR(500)
);

-- 按时间倒序翻页是主查询，按人/动作过滤是次要查询
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log (ts DESC);
CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_log (username, ts DESC);
CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_log (action, ts DESC);
