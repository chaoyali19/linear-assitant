// Issue 标题与描述模板。可用变量仅限 TEMPLATE_FIELDS，其他变量会在校验时报错。
const TEMPLATE_FIELDS = ["模块", "问题概述", "复现步骤", "实际结果", "预期结果"];
const PLAIN_DEFAULT_DESCRIPTION = "复现步骤：\n{{复现步骤}}\n\n实际结果：\n{{实际结果}}\n\n预期结果：\n{{预期结果}}";

const DEFAULT_TEMPLATES = {
  title: "【{{模块}}】{{问题概述}}",
  description: PLAIN_DEFAULT_DESCRIPTION.replace(/^(复现步骤|实际结果|预期结果)：/gm, "**$1：**\n")
};