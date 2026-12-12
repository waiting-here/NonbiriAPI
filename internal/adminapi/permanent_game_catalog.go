package adminapi

import (
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/credits"
	"github.com/waiting-here/NonbiriAPI/internal/game"
	blueconfig "github.com/waiting-here/NonbiriAPI/internal/game/bluewhale/config"
	catchconfig "github.com/waiting-here/NonbiriAPI/internal/game/steadycatch/config"
	lakeconfig "github.com/waiting-here/NonbiriAPI/internal/lakenotes/config"
)

func addPermanentGameKeySpecs(known map[string]keySpec) {
	known[blueconfig.EnabledKey] = keySpec{kind: kindBool}
	for key, raw := range blueconfig.DefaultAmounts() {
		milli, err := credits.ParseAmount(raw)
		if err != nil {
			panic("invalid built-in Blue Whale amount: " + key)
		}
		known[key] = keySpec{kind: kindAmount, defAmount: milli}
	}
	known[catchconfig.EnabledKey] = keySpec{kind: kindBool}
	known[catchconfig.PriceKey] = keySpec{kind: kindAmount}
	known[catchconfig.RewardKey] = keySpec{kind: kindAmount}
	known[lakeconfig.EnabledKey] = keySpec{kind: kindBool}
	known[lakeconfig.ExchangesKey] = keySpec{kind: kindText, max: 2048, defStr: string(game.ConfigJSON(lakeconfig.Defaults()))}
}

func permanentGameZeroSemantics(key string) *localizedCatalogText {
	switch {
	case key == blueconfig.EnabledKey || key == catchconfig.EnabledKey:
		return catalogTextPtr("停止新开局，进行中的对局按原规则结算。", "Stops new games. Active games keep their original terms.")
	case key == lakeconfig.EnabledKey:
		return catalogTextPtr("暂停钓鱼和兑换，保留已有进度。", "Pauses fishing and exchanges while preserving progress.")
	case key == blueconfig.PriceKey || key == catchconfig.PriceKey:
		return catalogTextPtr("免费开局。", "Entry is free.")
	case key == catchconfig.RewardKey || strings.HasPrefix(key, "game_bluewhale_") && strings.Contains(key, "_first_reward_"):
		return catalogTextPtr("首次达标仍会记录，不发放积分。", "The first qualifying result is recorded without a credit award.")
	}
	return nil
}

func addPermanentGameCatalogMetadata() {
	add := func(key, zh, en, descriptionZh, descriptionEn string, unit localizedCatalogText, gates ...string) {
		catalogMetadataByKey[key] = catalogMetadata{"games", catalogText(zh, en), catalogText(descriptionZh, descriptionEn), unit, gates}
	}
	add(blueconfig.EnabledKey, "贪玩蓝鲸（测试）开关", "Blue Whale (Test) switch", "控制能否开始新航次。", "Controls new voyages.", unitNone, KeyGamesEnabled)
	add(blueconfig.PriceKey, "蓝鲸航次费用", "Blue Whale entry price", "新开航次收取一次。续玩存档和标准通关后继续深潜免费。", "Charged once per new voyage. Resuming a save or continuing into Endless is free.", unitMilli, blueconfig.EnabledKey)
	for _, mode := range []struct{ id, zh, en, goalZh, goalEn string }{
		{"express", "急速航次", "Express", "通关一班", "clearing one watch"},
		{"voyage", "标准航次", "Standard", "通关四班", "clearing four watches"},
		{"endless", "无尽深潜", "Endless", "击破第五班全部精英", "defeating all elites in watch five"},
	} {
		for _, band := range []struct{ suffix, label string }{
			{"", "A0"}, {"_a1", "A1–A3"}, {"_a4", "A4–A7"}, {"_a8", "A8–A10"},
			{"_a11", "A11–A13"}, {"_a14", "A14–A16"}, {"_a17", "A17–A20"},
		} {
			key := "game_bluewhale_" + mode.id + "_first_reward" + band.suffix + "_milli"
			add(key, "蓝鲸"+mode.zh+" "+band.label+" 首次达标奖励", "Blue Whale "+mode.en+" "+band.label+" reward",
				"首次"+mode.goalZh+"发放的通用悠哉积分。每个进阶可各领一次。",
				"General credits for "+mode.goalEn+" for the first time at each level.", unitMilli, blueconfig.EnabledKey)
		}
	}
	add("game_bluewhale_bossrush_first_reward_milli", "蓝鲸首领连战首王奖励", "Blue Whale Boss Rush reward", "首次击破一名首领发放的通用悠哉积分。", "General credits for defeating your first boss in Boss Rush.", unitMilli, blueconfig.EnabledKey)
	add("game_bluewhale_escort_first_reward_milli", "蓝鲸护航救援首次成功奖励", "Blue Whale Escort reward", "首次护送至少一批获救者抵港发放的通用悠哉积分。", "General credits for bringing at least one group to port for the first time.", unitMilli, blueconfig.EnabledKey)
	add(catchconfig.EnabledKey, "稳稳地接住你开关", "Steady Catch switch", "控制新开局，已受理对局按原条款结算。", "Controls new sessions; accepted games keep their original terms.", unitNone, KeyGamesEnabled)
	add(catchconfig.PriceKey, "稳稳地接住你门票", "Steady Catch entry price", "每局门票，零表示免费。", "Entry price per game; zero means free.", unitMilli, catchconfig.EnabledKey)
	add(catchconfig.RewardKey, "稳稳地接住你首通奖励", "Steady Catch first-clear reward", "首次通关发放的游戏积分；零表示不发奖励。", "Game credits for the first clear; zero means no reward.", unitMilli, catchconfig.EnabledKey)
	add(lakeconfig.EnabledKey, "垂钓手记开关", "Lake Notes switch", "免费游玩；关闭时暂停钓鱼和兑换，保留进度。", "Free to play. Closing pauses casts and exchanges while preserving progress.", unitNone, KeyGamesEnabled)
	add(lakeconfig.ExchangesKey, "垂钓手记兑换设置", "Lake Notes exchanges", "在小游戏设置中分别配置四个兑换方向和每份数量。", "Configure the four exchange directions and amounts per lot in game settings.", unitNone, lakeconfig.EnabledKey)
}
