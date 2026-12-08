package app

import (
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/auth"
)

// Topics help a model find a route using the operator's words. They annotate
// the already authorized catalog and never determine effects or permissions.
var managementTopics = map[string]string{
	"abuse-audit":               "滥用 风险审计 客户端规则 扫描",
	"activities":                "常驻活动 疯狂星期四",
	"activity":                  "站点活跃度",
	"ai":                        "AI 助手 驱动 审核 记忆 对话",
	"alerts":                    "告警",
	"announcements":             "公告",
	"attendance":                "签到",
	"blacklist":                 "黑名单",
	"charity-models":            "公益模型 绑定 计价 请求适配",
	"charity-binding-presets":   "公益绑定预设",
	"charity-price-templates":   "公益价格模板",
	"config":                    "站点配置",
	"diagnostics":               "诊断",
	"donations":                 "捐赠 审批 目录 绑定",
	"donation-keys":             "捐赠密钥 批量",
	"donation-sources":          "捐赠来源",
	"economy-audit":             "经济审计 积分",
	"egress":                    "出站路由 Cloudflare",
	"endpoint-backoff-options":  "端点退避选项",
	"endpoint-backoff-policies": "端点退避策略",
	"endpoint-backoff-policy":   "端点退避策略",
	"endpoint-create-options":   "端点创建选项",
	"gacha":                     "抽卡 统计 商店",
	"games":                     "游戏 对局 陪玩",
	"inactivity-policy":         "不活跃 清理",
	"legal-holds":               "法律保留",
	"limited-activities":        "限时活动",
	"logs":                      "请求日志 调用记录",
	"log-searches":              "请求日志 后台查询",
	"mainstream-channels":       "主流渠道",
	"maintenance":               "维护模式",
	"management-operations":     "管理操作 审计记录",
	"overview":                  "概览 端点 标签",
	"pools":                     "奖池",
	"reports":                   "举报",
	"rewards":                   "奖励 兑换码",
	"site-config":               "站点配置 设置",
	"time":                      "时间",
	"time-context":              "时间上下文",
	"time-zones":                "时区",
	"usage":                     "用量",
	"users":                     "用户 账号 权限 封禁 积分",
}

type managementEntry struct {
	auth.ManagementRoute
	Topic         string `json:"topic,omitempty"`
	Download      bool   `json:"download,omitempty"`
	ApprovalInput string `json:"approval_input,omitempty"`
}

func catalogEntry(route auth.ManagementRoute, automatic bool) managementEntry {
	_, path, _ := strings.Cut(route.Route, " ")
	path = strings.TrimPrefix(strings.TrimPrefix(path, "/admin/api/"), "/api/steward/")
	domain, rest, _ := strings.Cut(path, "/")
	topic := managementTopics[domain]
	switch {
	case strings.HasPrefix(rest, "fat-fish/"):
		topic += " 大肥鱼 关卡"
	case strings.HasPrefix(rest, "picture-book/"):
		topic += " 绘本 图像生成"
	case strings.HasPrefix(rest, "whale-haven/"):
		topic += " 贪玩蓝鲸"
	case strings.HasPrefix(rest, "bidding/"):
		topic += " 竞标"
	case strings.HasPrefix(rest, "blackjack/"):
		topic += " 二十一点"
	case strings.HasPrefix(rest, "gwent/"):
		topic += " 昆特牌"
	case strings.HasPrefix(rest, "lake-notes/"):
		topic += " 垂钓手记 钓鱼"
	case strings.HasPrefix(rest, "likes/"):
		topic += " 点赞"
	}
	entry := managementEntry{ManagementRoute: route, Topic: topic}
	if !automatic {
		entry.Download = auth.ManagementExport(route.Route)
		entry.ApprovalInput = managementApprovalField(route.Route)
	}
	return entry
}

func (e managementEntry) matches(search string) bool {
	text := strings.ToLower(e.Route + " " + e.Topic + " " + string(e.Effect))
	if e.Download {
		text += " 导出 下载"
	}
	for _, word := range strings.Fields(strings.ToLower(search)) {
		if !strings.Contains(text, word) {
			return false
		}
	}
	return true
}
