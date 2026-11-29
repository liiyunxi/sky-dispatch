package com.skydispatch.audit;

import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

/**
 * 标注写接口的审计语义。
 *
 * <p>不标注也能被审计（兜底用「METHOD 路径」作为动作名），
 * 但标注后列表里显示的是「创建订单」「批量派单」这类人话，
 * 复盘时不必再对照接口文档。
 *
 * <p>示例：{@code @Audit(value = "创建订单", target = "ORDER")}
 */
@Target(ElementType.METHOD)
@Retention(RetentionPolicy.RUNTIME)
public @interface Audit {

    /** 动作中文名，如「创建订单」。 */
    String value();

    /** 目标类型，如 ORDER / TASK / DRONE / ZONE / SIMULATION / SCENARIO。 */
    String target() default "";
}
