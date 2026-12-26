//! 生成 Prompt 的纯组装函数。
//!
//! 设计规格：`docs/superpowers/specs/2026-11-19-generation-grounding-design.md`。
//!
//! 纪律：这里只拼字符串，不读库、不调模型；所有事实与知识的取舍都在
//! `geo_domain::grounding` 里完成。五个入口共享同一段 `【引用规则】`，
//! 避免各服务自己漏掉「不得编造」那条约束。

use geo_domain::{
    compliance, ArticleDirection, ArticleTemplate, Grounding, IntentCategory, Project,
};

/// 五个生成入口共用的合规写作规则。
///
/// 🔴 刻意**不列举**词库里的具体禁语：Prompt 里出现「保证排名 / 第一 / 100%」这类词，
/// 会被部分服务商的内容审核当成敏感内容，整次生成直接失败。这里只说规则本身，
/// 让模型按语义避开；动态上下文里的残留词再由 [`sanitize_for_model`] 脱敏。
pub(crate) const COMPLIANCE_RULE: &str = "遵守《中华人民共和国广告法》与平台内容规范；\
不使用夸大、最高级或排他性表述，不承诺排名、流量或效果，不编造资质、案例与数据；\
输出前自检，发现不合规表述先改写再输出。";

/// 送模型前把动态上下文里的红线词换成占位串（见 [`compliance::mask_terms`]）。
pub(crate) fn sanitize_for_model(text: impl AsRef<str>) -> String {
    compliance::mask_terms(text.as_ref())
}

pub(crate) fn keyword_prompt(
    project: &Project,
    grounding: &Grounding,
    existing: &str,
    kinds: &str,
    target: usize,
) -> String {
    // 🔴 `intent` 是必填字段，但用户没选过它。不把可取的值告诉模型，
    // 模型会自由发挥（「购买意图」「行业术语」…），落库前按契约认不出就只能丢，
    // 于是「生成关键词」稳定返回 0 条（2026-11-20 走查缺陷）。
    // 与 FAQ 提示词同一口径：中文标签 + 稳定 id 一起给。
    let intents = IntentCategory::all()
        .iter()
        .map(|intent| format!("{}（{}）", intent.label_zh(), intent.as_str()))
        .collect::<Vec<_>>()
        .join("、");
    sanitize_for_model(format!(
        "企业：{brand}；行业：{industry}；地区：{region}；官网：{website}\n\
         {grounding}\n\
         已有词（不要重复）：{existing}\n\
         请生成最多 {target} 条中文关键词，类型只能是：{kinds}。\n\
         每条关键词还要给 intent，只能取：{intents}。\n\
         要求：{rule} 只输出 JSON。",
        brand = project.brand_name,
        industry = industry_label(project),
        region = project.region,
        website = project.website.as_deref().unwrap_or("未填写"),
        grounding = grounding.render(),
        existing = if existing.is_empty() { "无" } else { existing },
        rule = COMPLIANCE_RULE,
    ))
}

pub(crate) fn faq_prompt(
    project: &Project,
    grounding: &Grounding,
    existing: &str,
    intents: &str,
    target: usize,
) -> String {
    sanitize_for_model(format!(
        "企业：{brand}；行业：{industry}；地区：{region}；官网：{website}\n\
         {grounding}\n\
         已有问题（不要重复）：{existing}\n\
         请生成最多 {target} 条中文 FAQ，意图覆盖：{intents}。\n\
         问题要像真实用户会问的；答案给可核验的事实与步骤，可用 Markdown 列表。\n\
         要求：{rule} 只输出 JSON。",
        brand = project.brand_name,
        industry = industry_label(project),
        region = project.region,
        website = project.website.as_deref().unwrap_or("未填写"),
        grounding = grounding.render(),
        existing = if existing.is_empty() { "无" } else { existing },
        rule = COMPLIANCE_RULE,
    ))
}

pub(crate) fn kb_prompt(
    project: &Project,
    grounding: &Grounding,
    existing: &str,
    modules: &str,
    target: usize,
) -> String {
    sanitize_for_model(format!(
        "企业：{brand}；行业：{industry}；地区：{region}；官网：{website}\n\
         {grounding}\n\
         已有标题（不要重复）：{existing}\n\
         请生成最多 {target} 条可复用知识条目，模块只能是：{modules}。\n\
         【知识卡标准】\n\
         - 一条只表达一个可复用知识单元；不要把多段文章、整篇指南或 FAQ 合集塞进一条。\n\
         - statement 用一句或两句可直接复用的定义、事实或话术；只有案例、步骤、对照确有必要时才用 text。\n\
         - 事实、参数、资质、案例、客户与数字只能来自官方口径、已核实知识库或项目档案；没有依据的内容不要写成条目。\n\
         - 不要生成“未提供的信息”“资料缺口”“待确认清单”这类条目；缺失资料只写进 gaps，不得塞进 items。\n\
         - link/image/video/file 只能使用输入中已经明确给出的 URL；不得猜测网址、文件名或媒体地址。\n\
         - 事实卡与表达卡分开：产品知识写可核验事实；卖点、话术写可复用表达，但不得把未证实效果写成事实。\n\
         - 所选模块尽量均衡覆盖；话术条目的 scenario 只允许用在 sales_script / support_script。\n\
         每条给出 module、kind（statement/text/link/image/video/file）、title、body_markdown，\
         可选 url、mime、tags。\n\
         输出 JSON：{{\"items\":[...],\"gaps\":[\"缺少的资料\"]}}；gaps 只列缺口，不进入 items。\n\
         要求：{rule}",
        brand = project.brand_name,
        industry = industry_label(project),
        region = project.region,
        website = project.website.as_deref().unwrap_or("未填写"),
        grounding = grounding.render(),
        existing = if existing.is_empty() { "无" } else { existing },
        rule = COMPLIANCE_RULE,
    ))
}

pub(crate) fn direction_prompt(
    project: &Project,
    grounding: &Grounding,
    existing: &str,
    target: usize,
) -> String {
    sanitize_for_model(format!(
        "企业：{brand}；行业：{industry}；地区：{region}；官网：{website}\n\
         {grounding}\n\
         已有方向（不要重复）：{existing}\n\
         请给出最多 {target} 个中文内容方向，每个方向包含 title（一句话主题）与 summary\
         （写给谁、在什么场景下写）。只输出 JSON：{{\"items\":[{{\"title\":\"...\",\
         \"summary\":\"...\"}}]}}；{rule}",
        brand = project.brand_name,
        industry = industry_label(project),
        region = project.region,
        website = project.website.as_deref().unwrap_or("未填写"),
        grounding = grounding.render(),
        existing = if existing.is_empty() { "无" } else { existing },
        rule = COMPLIANCE_RULE,
    ))
}

pub(crate) fn article_prompt(
    project: &Project,
    rendered: &str,
    template: &ArticleTemplate,
    direction: &ArticleDirection,
    grounding: &Grounding,
) -> String {
    let products = join_or_unbound(&template.bindings.product_names);
    let keywords = join_or_unbound(&template.bindings.keyword_texts);
    let audience = template
        .bindings
        .audience
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("未绑定");
    let direction_title = if direction.title.trim().is_empty() {
        "未填写"
    } else {
        direction.title.trim()
    };
    let direction_summary = if direction.summary.trim().is_empty() {
        "未填写"
    } else {
        direction.summary.trim()
    };
    sanitize_for_model(format!(
        "企业：{brand}；行业：{industry}；地区：{region}；官网：{website}。\n\
         【文章任务】\n方向标题：{direction_title}\n方向说明：{direction_summary}\n\
         模板要求：{rendered}\n绑定产品：{products}\n绑定关键词：{keywords}\n目标人群：{audience}\n\
         {grounding}\n\
         【GEO 写作要求】\n\
         - 开头先用约 80-150 字直接回答核心问题，形成可独立引用的结论。\n\
         - 用 2-5 个 H2 按用户真实问题组织；每节开头先给结论，再给依据、步骤或对比，并保证单节可独立阅读。\n\
         - 关键参数、数字、资质、案例与客户名称只能来自官方口径或已核实知识；没有依据时不要补造具体值。\n\
         - 不要另起“未提供信息 / 资料缺口 / 待确认”清单；资料不足时自然避开无依据的具体结论，不写空泛宣传。\n\
         - 按主题选用定义、选择维度、对比表、步骤清单、适用或不适用的边界、FAQ 中的一至两种，不要堆砌套话。\n\
         - 模板中未替换的 {{{{slot}}}} 记号表示尚未绑定，不要自行补造具体名称或数字。\n\
         文风：{style}；目标字数：{length}。\n\
         只输出 JSON：{{\"title\":\"...\",\"body_markdown\":\"...\"}}；\
         {rule}",
        brand = project.brand_name,
        industry = industry_label(project),
        region = project.region,
        website = project.website.as_deref().unwrap_or("未填写"),
        direction_title = direction_title,
        direction_summary = direction_summary,
        rendered = rendered,
        products = products,
        keywords = keywords,
        audience = audience,
        grounding = grounding.render(),
        style = if template.style.is_empty() {
            "专业、克制"
        } else {
            &template.style
        },
        length = template.length,
        rule = COMPLIANCE_RULE,
    ))
}

fn join_or_unbound(values: &[String]) -> String {
    let joined = values
        .iter()
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .collect::<Vec<_>>()
        .join("、");
    if joined.is_empty() {
        "未绑定".to_string()
    } else {
        joined
    }
}

/// 项目行业的人类可读名：`industry_label` 优先（`Other` 的自定义名），否则枚举标签。
///
/// 题库模板上下文与模型扩写 Prompt 共用这一份口径，避免自定义行业被写成「其他行业」。
pub(crate) fn industry_label(project: &Project) -> &str {
    if let Some(label) = project
        .industry_label
        .as_deref()
        .map(str::trim)
        .filter(|label| !label.is_empty())
    {
        return label;
    }
    project.industry.label_zh()
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{DateTime, Utc};
    use geo_domain::{
        ArticleDirection, ArticleDirectionSource, ArticleDirectionStatus, ArticleTemplateBindings,
        ContentStatus, EntityCard, EntityFields, FieldStatus, GroundingBudget, GroundingInput,
        Industry, KbEntry, KbEntryId, KbEntryKind, KbModule, KbSource, Language, ProductSpec,
        ProjectId, ProjectStatus,
    };

    fn now() -> DateTime<Utc> {
        DateTime::parse_from_rfc3339("2026-11-19T00:00:00Z")
            .unwrap()
            .with_timezone(&Utc)
    }

    fn project() -> Project {
        Project {
            id: ProjectId::new(),
            name: "宏宇项目".to_string(),
            brand_name: "宏宇".to_string(),
            aliases: vec!["宏宇环保".to_string()],
            website: Some("https://example.com".to_string()),
            region: "浙江".to_string(),
            language: Language::ZhCn,
            industry: Industry::B2bManufacturing,
            industry_label: None,
            tags: vec!["水泵".to_string()],
            status: ProjectStatus::Active,
            archived_at: None,
            created_at: now(),
            updated_at: now(),
        }
    }

    fn grounding(project: &Project) -> Grounding {
        let card = EntityCard::from_manual(
            project.id,
            EntityFields {
                standard_name: "宏宇环保科技有限公司".to_string(),
                qualifications: vec!["ISO 9001".to_string()],
                products: vec![ProductSpec {
                    name: "立式管道离心泵".to_string(),
                    params: vec!["流量 50m³/h".to_string()],
                    note: None,
                }],
                differentiators: vec!["耐腐蚀泵体".to_string()],
                ..Default::default()
            },
            now(),
        );
        let entry = KbEntry {
            id: KbEntryId::new(),
            project_id: project.id,
            module: KbModule::SellingPoint,
            kind: KbEntryKind::Text,
            title: "双相不锈钢泵体".to_string(),
            body_markdown: "泵体采用双相不锈钢，适合沿海高盐雾环境。".to_string(),
            url: None,
            mime: None,
            tags: vec!["耐腐蚀".to_string()],
            status: ContentStatus::Approved,
            source: KbSource::Manual,
            scenario: None,
            verified_at: Some(now()),
            position: 0,
            created_at: now(),
            updated_at: now(),
        };
        let focus = geo_domain::focus_terms(project, Some(&card));
        Grounding::build(GroundingInput {
            project,
            card: Some(&card),
            entries: &[entry],
            modules: &[KbModule::SellingPoint],
            focus: &focus,
            budget: GroundingBudget::default(),
        })
    }

    fn template(project: &Project) -> ArticleTemplate {
        ArticleTemplate {
            id: "t1".to_string(),
            project_id: project.id,
            direction_id: "d1".to_string(),
            name: "选型指南".to_string(),
            prompt_template: "写一篇关于{{product}}的文章".to_string(),
            slots: vec![],
            bindings: ArticleTemplateBindings::default(),
            kb_modules: vec![KbModule::SellingPoint],
            style: "专业、克制".to_string(),
            length: 1200,
            created_at: now(),
            updated_at: now(),
        }
    }

    fn direction(project: &Project) -> ArticleDirection {
        ArticleDirection {
            id: "d1".to_string(),
            project_id: project.id,
            title: "选型指南".to_string(),
            summary: "写给采购负责人".to_string(),
            source: ArticleDirectionSource::Manual,
            status: ArticleDirectionStatus::Active,
            created_at: now(),
        }
    }

    fn assert_grounded(prompt: &str) {
        assert!(prompt.contains("宏宇环保科技有限公司"), "{prompt}");
        assert!(prompt.contains("双相不锈钢泵体"), "{prompt}");
        assert!(prompt.contains("引用规则"), "{prompt}");
        assert!(prompt.contains("不得编造"), "{prompt}");
    }

    fn assert_prompt_is_clean(prompt: &str) {
        let hits = geo_domain::compliance::scan(prompt);
        assert!(
            hits.is_empty(),
            "生成 Prompt 含红线词 {:?}：{prompt}",
            hits.iter().map(|hit| hit.term.as_str()).collect::<Vec<_>>()
        );
    }

    /// 🔴 规则 6 的生成侧守卫：模型输入本身不得出现红线词。
    ///
    /// 直接列出「保证排名 / 第一 / 100%」当禁语，会被部分服务商的内容审核判成敏感内容，
    /// 整次生成直接失败。五个入口统一改成中性合规规则，这里逐条钉住。
    #[test]
    fn all_generation_prompts_are_free_of_adlaw_terms() {
        let project = project();
        let grounding = grounding(&project);
        let template = template(&project);
        let rendered = geo_domain::render_prompt(&template.prompt_template, &[]);
        assert_prompt_is_clean(&keyword_prompt(&project, &grounding, "旧词", "product", 6));
        assert_prompt_is_clean(&faq_prompt(&project, &grounding, "旧问题", "售后", 4));
        assert_prompt_is_clean(&kb_prompt(&project, &grounding, "旧标题", "product", 4));
        assert_prompt_is_clean(&direction_prompt(&project, &grounding, "旧方向", 3));
        assert_prompt_is_clean(&article_prompt(
            &project,
            &rendered,
            &template,
            &direction(&project),
            &grounding,
        ));
    }

    #[test]
    fn prompt_masks_adlaw_terms_from_project_and_grounding() {
        let mut project = project();
        project.brand_name = "保证排名".to_string();
        let grounding = grounding(&project);
        let prompt = keyword_prompt(&project, &grounding, "旧词", "product", 6);
        assert!(!prompt.contains("保证排名"), "{prompt}");
        assert!(
            prompt.contains(geo_domain::compliance::MASKED_TERM),
            "{prompt}"
        );
        assert_prompt_is_clean(&prompt);
    }

    #[test]
    fn keyword_prompt_carries_facts_and_knowledge() {
        let project = project();
        let prompt = keyword_prompt(&project, &grounding(&project), "旧词", "product", 6);
        assert_grounded(&prompt);
        assert!(prompt.contains("最多 6 条"));
        assert!(prompt.contains("product"));
    }

    #[test]
    fn faq_prompt_carries_facts_and_knowledge() {
        let project = project();
        let prompt = faq_prompt(&project, &grounding(&project), "", "售后与口碑", 4);
        assert_grounded(&prompt);
        assert!(prompt.contains("售后与口碑"));
    }

    #[test]
    fn kb_prompt_carries_facts_and_knowledge() {
        let project = project();
        let prompt = kb_prompt(&project, &grounding(&project), "", "selling_point", 3);
        assert_grounded(&prompt);
        assert!(prompt.contains("selling_point"));
    }

    #[test]
    fn kb_prompt_uses_knowledge_card_contract_and_sends_gaps_separately() {
        let project = project();
        let prompt = kb_prompt(&project, &grounding(&project), "", "selling_point", 3);
        assert!(prompt.contains("一条只表达一个"), "{prompt}");
        assert!(prompt.contains("gaps"), "{prompt}");
        assert!(prompt.contains("不要生成"), "{prompt}");
        assert!(prompt.contains("资料缺口"), "{prompt}");
    }

    #[test]
    fn direction_prompt_carries_facts_and_knowledge() {
        let project = project();
        let prompt = direction_prompt(&project, &grounding(&project), "", 5);
        assert_grounded(&prompt);
        assert!(prompt.contains("内容方向"));
    }

    #[test]
    fn article_prompt_carries_template_and_grounding() {
        let project = project();
        let template = template(&project);
        let prompt = article_prompt(
            &project,
            "写一篇关于立式管道离心泵的文章",
            &template,
            &direction(&project),
            &grounding(&project),
        );
        assert_grounded(&prompt);
        assert!(prompt.contains("写一篇关于立式管道离心泵的文章"));
        assert!(prompt.contains("专业、克制"));
        assert!(prompt.contains("1200"));
        assert!(prompt.contains("方向标题：选型指南"), "{prompt}");
        assert!(prompt.contains("方向说明：写给采购负责人"), "{prompt}");
        assert!(prompt.contains("开头先用约 80-150 字"), "{prompt}");
        assert!(prompt.contains("GEO 写作要求"), "{prompt}");
    }

    #[test]
    fn unconfirmed_fields_are_not_promoted_to_facts() {
        let project = project();
        let mut card = EntityCard::from_manual(
            project.id,
            EntityFields {
                standard_name: "宏宇环保科技有限公司".to_string(),
                price_range: Some("2-8 万元".to_string()),
                ..Default::default()
            },
            now(),
        );
        card.field_status
            .insert("price_range".to_string(), FieldStatus::Pending);
        let focus = geo_domain::focus_terms(&project, Some(&card));
        let grounding = Grounding::build(GroundingInput {
            project: &project,
            card: Some(&card),
            entries: &[],
            modules: &[],
            focus: &focus,
            budget: GroundingBudget::default(),
        });
        assert!(grounding.facts.contains("价格区间：2-8 万元（待确认）"));
        assert!(!grounding.fact_fields.contains(&"price_range"));
    }
}
