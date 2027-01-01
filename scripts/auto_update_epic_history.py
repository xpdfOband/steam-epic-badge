"""
Epic 免费游戏自动追新脚本
============================
由 GitHub Actions 定时运行，从 Epic API 拉取当前与即将免费游戏，
自动校验 Steam AppID 并补充到 data/epic_history.json。

纯 Python 标准库实现，零外部依赖。
"""

import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime

# ============================================================
# 配置
# ============================================================
EPIC_API_URL = (
    "https://store-site-backend-static-ipv4.ak.epicgames.com/"
    "freeGamesPromotions?locale=en-US&country=US&allowCountries=US"
)
STEAM_SEARCH_URL = "https://store.steampowered.com/api/storesearch/"
STEAM_APPDETAILS_URL = "https://store.steampowered.com/api/appdetails"

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_DIR = os.path.dirname(SCRIPT_DIR)
DATA_DIR = os.path.join(PROJECT_DIR, "data")
HISTORY_PATH = os.path.join(DATA_DIR, "epic_history.json")

EDITION_PATTERNS = [
    r":?\s*game of the year edition$",
    r":?\s*goty edition$",
    r":?\s*definitive edition$",
    r":?\s*complete edition$",
    r":?\s*platinum edition$",
    r":?\s*enhanced edition$",
    r":?\s*standard edition$",
    r":?\s*deluxe edition$",
    r":?\s*gold edition$",
    r":?\s*masterpiece edition$",
    r":?\s*celebration edition$",
    r":?\s*ultimate edition$",
    r":?\s*starter edition$",
    r":?\s*challenger edition$",
    r":?\s*desktop edition$",
    r":?\s*sunset edition$",
    r":?\s*midnight edition$",
    r":?\s*20 year celebration$",
    r":?\s*the final cut$",
    r":?\s*classic collection$",
    r":?\s*shadows edition$",
    r":?\s*special edition$",
    r":?\s*remastered$",
]


# ============================================================
# 工具函数
# ============================================================
def log(msg):
    """带时间戳的日志"""
    ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    print(f"[{ts}] {msg}")


def normalize(s):
    """严格标准化游戏名（去除商标与标点）"""
    if not s:
        return ""
    s = s.lower().strip()
    s = s.replace("™", "").replace("®", "").replace("©", "")
    s = s.replace("–", " ").replace("—", " ").replace("&", " and ")
    s = re.sub(r"[^a-z0-9\u4e00-\u9fff]+", "", s)
    return s


def strip_edition(s):
    """去掉常见版本后缀，用于匹配 Steam 本体 AppID"""
    if not s:
        return ""
    t = s.strip()
    t = re.sub(r"[™®©]", "", t)
    t = re.sub(r"\s+[–—-]\s+", ": ", t)
    prev = None
    while prev != t:
        prev = t
        for pat in EDITION_PATTERNS:
            t = re.sub(pat, "", t, flags=re.IGNORECASE).strip(" :-–—")
    return t


def extract_epic_slug(elem):
    """从 Epic API 条目中稳健提取 slug"""
    candidates = []
    for m in elem.get("offerMappings") or []:
        if m.get("pageSlug"):
            candidates.append(m["pageSlug"])
    catalog_ns = elem.get("catalogNs") or {}
    for m in catalog_ns.get("mappings") or []:
        if m.get("pageSlug"):
            candidates.append(m["pageSlug"])
    for key in ("productSlug", "urlSlug", "offerId"):
        if elem.get(key):
            candidates.append(elem[key])

    for raw in candidates:
        slug = str(raw).strip()
        slug = re.sub(r"/home$", "", slug, flags=re.IGNORECASE)
        if slug:
            return slug
    return ""


def http_get_json(url, timeout=20, retries=2):
    """发送 GET 请求并解析 JSON"""
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(
                url,
                headers={
                    "Accept": "application/json",
                    "User-Agent": "steam-epic-badge-updater/1.1",
                },
            )
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except Exception as e:
            if "429" in str(e) and attempt < retries:
                time.sleep(3 * (attempt + 1))
            elif attempt == retries:
                log(f"  [WARN] 请求失败 {url}: {e}")
                return None
            else:
                time.sleep(1.5)
    return None


def match_steam_appid(title):
    """
    通过 Steam 官方 storesearch + appdetails 高置信度匹配 steam_appid。
    仅在标题（或去版本后缀后）严格相等且类型为 game/dlc 时返回 AppID，
    宁可留空也不误填错误 ID。
    """
    base_title = strip_edition(title)
    target_keys = {k for k in (normalize(title), normalize(base_title)) if k}
    if not target_keys:
        return None

    queries = []
    for q in (title, base_title):
        if q and q not in queries:
            queries.append(q)

    candidate_id = None
    for q in queries:
        url = f"{STEAM_SEARCH_URL}?term={urllib.parse.quote(q)}&l=english&cc=US"
        data = http_get_json(url, timeout=15)
        time.sleep(1.0)
        if not data:
            continue
        for item in (data.get("items") or [])[:5]:
            name = item.get("name", "")
            aid = item.get("id")
            if not aid:
                continue
            item_key = normalize(name)
            item_base_key = normalize(strip_edition(name))
            if item_key in target_keys or (item_base_key and item_base_key in target_keys):
                candidate_id = int(aid)
                break
        if candidate_id:
            break

    if not candidate_id:
        return None

    # 二次调用 appdetails 校验真实名称与类型
    details_url = f"{STEAM_APPDETAILS_URL}?appids={candidate_id}&l=english"
    details_resp = http_get_json(details_url, timeout=15)
    time.sleep(1.0)
    if not details_resp or str(candidate_id) not in details_resp:
        return None

    entry = details_resp[str(candidate_id)]
    if not entry.get("success"):
        return None

    d = entry.get("data") or {}
    verified_name = d.get("name", "")
    verified_type = d.get("type", "")
    if verified_type not in ("game", "dlc"):
        log(f"  [跳过] {title}: 候选 {candidate_id} ({verified_name}) 类型为 {verified_type}")
        return None

    vk = normalize(verified_name)
    vbk = normalize(strip_edition(verified_name))
    if vk in target_keys or (vbk and vbk in target_keys):
        log(f"  [匹配] {title} -> Steam AppID {candidate_id} ({verified_name})")
        return candidate_id

    log(f"  [放弃] {title}: appdetails 名称不符 ({verified_name})")
    return None


# ============================================================
# Epic API 请求
# ============================================================
def fetch_free_games():
    """从 Epic API 获取当前/即将免费的游戏（排除 ADD_ON）"""
    log("请求 Epic API...")
    data = http_get_json(EPIC_API_URL, timeout=30)
    if not data:
        log("API 请求失败")
        sys.exit(1)

    elements = (
        data.get("data", {})
        .get("Catalog", {})
        .get("searchStore", {})
        .get("elements", [])
    )
    log(f"API 返回 {len(elements)} 个条目")

    free_games = []

    for elem in elements:
        title = (elem.get("title") or "").strip()
        if not title:
            continue

        # 排除纯 DLC/道具包
        if elem.get("offerType") == "ADD_ON":
            log(f"  [忽略 ADD_ON] {title}")
            continue

        promotions = elem.get("promotions")
        if not promotions:
            continue

        free_dates = []
        seen_ranges = set()
        for group_key in ("promotionalOffers", "upcomingPromotionalOffers"):
            for promo_group in promotions.get(group_key) or []:
                for offer in promo_group.get("promotionalOffers") or []:
                    if offer.get("discountSetting", {}).get("discountPercentage") == 0:
                        start = offer["startDate"][:10]
                        end = offer["endDate"][:10]
                        rkey = (start, end)
                        if rkey not in seen_ranges:
                            seen_ranges.add(rkey)
                            free_dates.append({
                                "start": start,
                                "end": end,
                                "type": "giveaway",
                            })

        if not free_dates:
            continue

        image = None
        for img in elem.get("keyImages") or []:
            if img.get("type") in ("DieselStoreFrontWide", "OfferImageWide"):
                image = img.get("url")
                break
        if not image and elem.get("keyImages"):
            image = elem["keyImages"][0].get("url")

        epic_id = extract_epic_slug(elem)

        free_games.append({
            "title": title,
            "epic_id": epic_id,
            "free_dates": free_dates,
            "image": image,
        })

    log(f"筛选出 {len(free_games)} 款当前/即将免费的游戏")
    return free_games


# ============================================================
# 数据合并
# ============================================================
def load_history():
    """加载现有历史数据"""
    if not os.path.exists(HISTORY_PATH):
        log(f"历史文件不存在: {HISTORY_PATH}，将创建新文件")
        return {"games": [], "last_updated": None}

    with open(HISTORY_PATH, "r", encoding="utf-8") as f:
        data = json.load(f)
    log(f"加载历史数据: {len(data.get('games', []))} 条记录")
    return data


def find_game(history_games, title, epic_id):
    """在历史记录中严格查找匹配游戏（禁用子串包含防止误合并）"""
    norm_title = normalize(title)
    norm_epic_id = (epic_id or "").strip().lower()

    for i, game in enumerate(history_games):
        existing_eid = (game.get("epic_id") or "").strip().lower()
        if (
            norm_epic_id
            and existing_eid == norm_epic_id
            and not norm_epic_id.startswith("mystery")
        ):
            return i, game

        if norm_title and normalize(game.get("title", "")) == norm_title:
            return i, game

    return None, None


def merge_free_games(history, api_games):
    """将 API 游戏合并到历史记录，并对新游戏尝试匹配 steam_appid"""
    games = history.get("games", [])
    added = 0
    updated = 0

    for api_game in api_games:
        _, existing = find_game(games, api_game["title"], api_game["epic_id"])

        if existing is None:
            steam_appid = match_steam_appid(api_game["title"])
            games.append({
                "title": api_game["title"],
                "epic_id": api_game["epic_id"],
                "steam_appid": steam_appid,
                "free_dates": sorted(api_game["free_dates"], key=lambda d: d["start"]),
                "image": api_game["image"],
                "status": "history",
            })
            added += 1
            log(
                f"  + 新增: {api_game['title']} "
                f"(steam_appid={steam_appid}, epic_id={api_game['epic_id']})"
            )
        else:
            existing_changed = False
            existing_dates = {
                (d.get("start", ""), d.get("end", ""))
                for d in existing.get("free_dates", [])
            }
            for fd in api_game["free_dates"]:
                key = (fd["start"], fd["end"])
                if key not in existing_dates:
                    existing.setdefault("free_dates", []).append(fd)
                    existing_dates.add(key)
                    existing_changed = True

            if api_game["epic_id"] and not existing.get("epic_id"):
                existing["epic_id"] = api_game["epic_id"]
                existing_changed = True

            if existing_changed:
                existing["free_dates"].sort(key=lambda d: d.get("start", ""))
                updated += 1
                log(f"  ~ 更新: {api_game['title']}")

    history["games"] = games
    if added > 0 or updated > 0:
        history["last_updated"] = datetime.now().strftime("%Y-%m-%d")

    return added, updated


# ============================================================
# 主流程
# ============================================================
def main():
    log("=== Epic 免费游戏自动追新 ===")

    api_games = fetch_free_games()
    if not api_games:
        log("没有发现免费游戏，退出")
        return

    history = load_history()
    added, updated = merge_free_games(history, api_games)

    if added > 0 or updated > 0:
        with open(HISTORY_PATH, "w", encoding="utf-8") as f:
            json.dump(history, f, indent=2, ensure_ascii=False)
            f.write("\n")

    log("=== 完成 ===")
    log(f"新增游戏: {added} 款")
    log(f"更新记录: {updated} 款")
    log(f"历史总记录: {len(history['games'])} 款")

    env_file = os.environ.get("GITHUB_OUTPUT")
    if env_file:
        with open(env_file, "a", encoding="utf-8") as f:
            if added > 0 or updated > 0:
                f.write("has_changes=true\n")
                f.write(f"added={added}\n")
                f.write(f"updated={updated}\n")
            else:
                f.write("has_changes=false\n")

    if added > 0 or updated > 0:
        print(f"\n::notice:: 发现 {added} 款新游戏，{updated} 款更新")
    else:
        print("\n无新游戏~")


if __name__ == "__main__":
    main()
