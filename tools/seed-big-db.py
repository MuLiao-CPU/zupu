#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
生成大规模族谱测试库（>=2200 人 / 33 世 / 16 字辈 / 每人有配偶 / 过继·兼祧·嗣祖 / 外纪 等）

特点：
  * 固定随机种子（默认 20261229），可重复运行、结果一致；
  * 表结构不在本脚本里手写 —— 首次运行时调用后端二进制走 db.Init/migrate 建表，
    与生产同一套 schema（包括 ALTER 补列、索引、settings 默认值、admin 账号）；
  * 灌数后再启动一次后端走 migrate：由 db.backfillLunarInfo 统一派生
    birth_lunar / birth_ganzhi / birth_era / death_*，避免手算出错；
  * 只操作 -db 指定的文件（默认 testdata/familytree-2000.db），不碰 data/data/familytree.db。

用法：
    python3 tools/seed-big-db.py \
        --db testdata/familytree-2000.db \
        --backend /path/to/familytree \
        [--seed 20261229] [--recreate] [--no-finalize] [--stats-only]

依赖：python3（仅标准库）+ 一个当前代码构建的 familytree 后端二进制。
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.request
from collections import defaultdict, deque

# ────────────────────────── 固定口径 ──────────────────────────

SEED = 20261229

# 新造 16 字派语（按世代循环使用；字不重复，detectGenerationWord 兜底也能唯一命中）
WORDS = list("德泽绵长光耀宗邦诗书继世忠孝传家")
POEM = "".join(WORDS)
assert len(WORDS) == 16 and len(set(WORDS)) == 16

FAMILY_SURNAME = "李"
FAMILY_NAME = "李氏家族"

# 世代设置：共 33 世；第 1 世 1 人（主根），之后按固定规则扩枝。
# 第 2~6 世每父 2 子 1 女；第 7 世 32 父 → 42 子；第 8 世起每世 42 父 → 42 子，
# 其中 8 父 2 子、26 父 1 子、8 父无子（无子者为过继/兼祧/招赘的承嗣目标）。
MAX_GEN = 33
BASE_YEAR = 1368       # 第 1 世生年（洪武元年）；每世平均 20 年 → 第 33 世约 2008 年
YEAR_STEP = 20
CURRENT_YEAR = 2026    # 卒年 <= 2025 视为已逝
ALIVE_CUTOFF = CURRENT_YEAR - 1

# 入赘家庭（入赘者所在世代；其女（岳父之女）同世，子女下一代）
RUZHUI_GENS = [9, 12, 15, 18, 21, 24, 27, 30]
RUZHUI_SURNAMES = ["王", "张", "赵", "孙", "周", "吴", "徐", "胡"]

# 外纪祖先（generational 0），其中第 1 位是第 1 世始祖的生父
WAIJI_COUNT = 4

# 配偶姓氏池（仅用于虚构配偶名，保证姓名唯一）
SPOUSE_SURNAMES = list("王张刘陈杨赵黄周吴徐孙胡朱高林何郭马罗梁")

# 过继 / 兼祧 / 嗣祖 / 养父 计划（C 世代 → 目标在 C-1 世；嗣祖目标在 C-2 世）
# 出继（单嗣父）：C=9..31 每世 1 例 + C=10..22 每世再加 1 例 = 36 例
CHUJI_GENS = list(range(9, 32)) + list(range(10, 23))
# 兼祧（>=2 条嗣父）：C=10..21 每世 1 例；其中 10/14/20 为 3 条嗣父
JIANTIAO_GENS = list(range(10, 22))
JIANTIAO_THREE = {10, 14, 20}
# 养父：C=9..20 每世 1 例 = 12 例
YANGFU_GENS = list(range(9, 21))
# 嗣祖：C=11..18 每世 1 例 = 8 例；其中 C=11/15 各 2 条嗣祖（兼祧嗣孙）
SIZU_GENS = list(range(11, 19))
SIZU_MULTI = {11, 15}

# 外部环境变量/文件权限说明
CN_DIGITS = "零一二三四五六七八九"


def cn_num(n: int) -> str:
    """1..99 → 中文数字（行一/行二…）。rank.js 可解析。"""
    if n <= 0:
        return "零"
    if n < 10:
        return CN_DIGITS[n]
    if n == 10:
        return "十"
    if n < 20:
        return "十" + CN_DIGITS[n - 10]
    if n < 100:
        s = CN_DIGITS[n // 10] + "十"
        if n % 10:
            s += CN_DIGITS[n % 10]
        return s
    return str(n)


def date_str(y: int, m: int, d: int) -> str:
    return f"{y:04d}-{m:02d}-{d:02d}"


# ────────────────────────── 数据模型 ──────────────────────────

class Member:
    __slots__ = (
        "id", "serial", "gen", "gender", "record_type", "clan_type",
        "surname", "given_name", "name", "generation_word", "rank",
        "father", "mother", "mother_spouse",
        "birth_year", "birth_month", "birth_day", "death_year", "death_month", "death_day",
        "lifespan", "no_heir", "lost_contact",
        "lineage_side", "lineage_adoption_id",
        "children", "spouses", "extra", "planned",
        "wife_member", "husband_member", "is_ruzhu_child", "is_ruzhu_wife",
        "adoptions",
    )

    def __init__(self):
        self.id = 0
        self.serial = 0
        self.gen = 1
        self.gender = 1
        self.record_type = "内纪"
        self.clan_type = "本生"
        self.surname = FAMILY_SURNAME
        self.given_name = ""
        self.name = ""
        self.generation_word = ""
        self.rank = ""
        self.father = None
        self.mother = None
        self.mother_spouse = None
        self.birth_year = 0
        self.birth_month = 1
        self.birth_day = 1
        self.death_year = None
        self.death_month = 1
        self.death_day = 1
        self.lifespan = 0
        self.no_heir = 0
        self.lost_contact = 0
        self.lineage_side = ""
        self.lineage_adoption_id = 0
        self.children = []
        self.spouses = []
        self.extra = False
        self.planned = True
        self.wife_member = None
        self.husband_member = None
        self.is_ruzhu_child = False
        self.is_ruzhu_wife = False
        self.adoptions = []


class Spouse:
    __slots__ = (
        "id", "member", "surname", "given_name", "name", "type", "sort_order",
        "marital_status", "son_in_law_type", "birth_year", "death_year",
    )

    def __init__(self):
        self.id = 0
        self.member = None
        self.surname = ""
        self.given_name = ""
        self.name = ""
        self.type = "正配"
        self.sort_order = 1
        self.marital_status = ""
        self.son_in_law_type = ""
        self.birth_year = 0
        self.death_year = None


class Adoption:
    __slots__ = ("id", "member", "father", "kind", "mother_spouse", "sort_order")

    def __init__(self):
        self.id = 0
        self.member = None
        self.father = None
        self.kind = "嗣父"
        self.mother_spouse = None
        self.sort_order = 0


# ────────────────────────── 生成器 ──────────────────────────

class Builder:
    def __init__(self):
        self.members: list[Member] = []
        self.planned_by_gen: dict[int, list[Member]] = defaultdict(list)
        self.spouses: list[Spouse] = []
        self.adoptions: list[Adoption] = []
        self._serial = 0
        self._member_id = 0
        self._spouse_id = 0
        self._adoption_id = 0
        self.ruzhu_fathers: set[Member] = set()
        self.used_adoptees: set[Member] = set()
        self.target_pool: dict[int, deque] = {}
        self.ruzhu_pairs: list[tuple[Member, Member]] = []

    # ---- 成员创建 ----
    def new_member(self, gen, gender, *, father=None, mother=None, record_type="内纪",
                   clan_type="本生", surname=FAMILY_SURNAME, planned=True, extra=False):
        self._serial += 1
        m = Member()
        m.serial = self._serial
        m.gen = gen
        m.gender = gender
        m.record_type = record_type
        m.clan_type = clan_type
        m.surname = surname
        m.planned = planned
        m.extra = extra
        m.father = father
        m.mother = mother
        if father is not None:
            father.children.append(m)
        if mother is not None:
            mother.children.append(m)
        # 生年：每世平均 20 年，±2 年抖动（父子最小差 16 岁，体检 parent_child_age 通过）
        jitter = ((m.serial * 7 + 3) % 5) - 2
        m.birth_year = BASE_YEAR + (gen - 1) * YEAR_STEP + jitter
        m.birth_month = 1 + (m.serial * 5) % 12
        m.birth_day = 1 + (m.serial * 11) % 28
        # 卒年：寿 55~85（虚岁 56~86）；卒年 > 2025 视为在世
        age = 55 + (m.serial * 13) % 31
        dy = m.birth_year + age
        if dy <= ALIVE_CUTOFF:
            m.death_year = dy
            m.death_month = 1 + (m.serial * 3) % 12
            m.death_day = 1 + (m.serial * 5) % 28
            m.lifespan = dy - m.birth_year + 1
        self.members.append(m)
        if planned:
            self.planned_by_gen[gen].append(m)
        return m

    # ---- 生成 1~33 世 + 入赘 + 外纪 ----
    def build_members(self):
        # 外纪（第 0 世）：第 1 位是始祖生父，其余为旁系先祖
        waiji = []
        for i in range(WAIJI_COUNT):
            g = 1 if i in (0, 2) else 2
            m = self.new_member(0, g, record_type="外纪", planned=False)
            waiji.append(m)

        # 第 1 世：唯一主根（生父为外纪第 1 人）
        founder = self.new_member(1, 1, father=waiji[0], planned=True)

        ruzhu_idx = 0
        for g in range(2, MAX_GEN + 1):
            fathers = [m for m in self.planned_by_gen[g - 1] if m.gender == 1]
            for idx, f in enumerate(fathers):
                if g <= 6:
                    sons = 2
                elif g == 7:
                    sons = 2 if idx < 12 else (1 if idx < 30 else 0)
                else:
                    sons = 2 if idx < 8 else (1 if idx < 34 else 0)
                for _ in range(sons):
                    self.new_member(g, 1, father=f, planned=True)
                # 每位父亲再添 1 女（保证女系成员数量与配偶/子女覆盖）
                self.new_member(g, 2, father=f, planned=True)

            # 入赘：本世挑一位「无子但有女」的父亲，让入赘者娶其女
            if g in RUZHUI_GENS:
                cands = [m for m in self.planned_by_gen[g - 1]
                         if m.gender == 1 and m not in self.ruzhu_fathers
                         and not any(c.gender == 1 for c in m.children)]
                cands.sort(key=lambda m: m.serial)
                if not cands:
                    raise RuntimeError(f"第 {g} 世找不到可招赘的无子父亲")
                father_in_law = cands[0]
                self.ruzhu_fathers.add(father_in_law)
                wife = next(c for c in father_in_law.children if c.gender == 2)
                wife.is_ruzhu_wife = True
                u = self.new_member(
                    g, 1, clan_type="入赘", extra=True, planned=False,
                    surname=RUZHUI_SURNAMES[ruzhu_idx % len(RUZHUI_SURNAMES)],
                )
                u.wife_member = wife
                wife.husband_member = u
                self.ruzhu_pairs.append((u, wife))
                # 入赘者的子女：1 子 1 女；父=入赘者，生母=本谱女性（走岳父推断）
                for gender in (1, 2):
                    c = self.new_member(g + 1, gender, father=u, mother=wife,
                                        extra=True, planned=False)
                    c.is_ruzhu_child = True
                ruzhu_idx += 1
        return founder, waiji

    # ---- 分配 id（按 世代 + 创建序），并生成姓名 ----
    def assign_ids_and_names(self):
        self.members.sort(key=lambda m: (m.gen, m.serial))
        for i, m in enumerate(self.members, 1):
            m.id = i
        for m in self.members:
            if m.record_type == "外纪":
                m.generation_word = ""
                m.given_name = f"外纪{m.id:04d}"
            else:
                w = WORDS[(m.gen - 1) % len(WORDS)]
                m.generation_word = w
                m.given_name = f"{w}{m.id:04d}"
            m.name = m.surname + m.given_name

    # ---- 配偶：每人至少 1 位，部分 2~3 位 ----
    def build_spouses(self):
        for m in self.members:
            # 入赘夫妻：两边的配偶行互指（妻的本谱配偶行标 son_in_law_type=入赘）
            if m.husband_member is not None:  # 本谱女性（招赘）
                u = m.husband_member
                s = Spouse()
                s.member = m
                s.surname = u.surname
                s.given_name = u.given_name
                s.name = u.name
                s.type = "正配"
                s.sort_order = 1
                s.son_in_law_type = "入赘"
                s.birth_year = u.birth_year
                s.death_year = u.death_year
                s.marital_status = "丧偶" if (u.death_year and u.death_year <= ALIVE_CUTOFF) else "在婚"
                self.spouses.append(s)
                m.spouses.append(s)
                continue
            if m.wife_member is not None:  # 入赘男性
                w = m.wife_member
                s = Spouse()
                s.member = m
                s.surname = w.surname
                s.given_name = w.given_name
                s.name = w.name
                s.type = "正配"
                s.sort_order = 1
                s.son_in_law_type = ""
                s.birth_year = w.birth_year
                s.death_year = w.death_year
                s.marital_status = "丧偶" if (w.death_year and w.death_year <= ALIVE_CUTOFF) else "在婚"
                self.spouses.append(s)
                m.spouses.append(s)
                continue

            # 普通成员：按 id 取模决定 1/2/3 位（外纪固定 1 位）
            if m.gender == 1:
                nsp = 3 if m.id % 23 == 0 else (2 if m.id % 7 == 0 else 1)
            else:
                nsp = 3 if m.id % 61 == 0 else (2 if m.id % 17 == 0 else 1)
            if m.record_type == "外纪":
                nsp = 1
            # 现代/年轻成员（生年+40 > 2020）不造多段婚姻，避免卒年落在不合理区间
            if nsp > 1 and m.birth_year + 40 > 2020:
                nsp = 1

            for i in range(nsp):
                self._spouse_serial = getattr(self, "_spouse_serial", 0) + 1
                ss = self._spouse_serial
                s = Spouse()
                s.member = m
                is_wife = (m.gender == 1)
                if is_wife:
                    s.surname = SPOUSE_SURNAMES[ss % len(SPOUSE_SURNAMES)]
                    s.given_name = f"配{ss:04d}"
                    s.type = ["正配", "继配", "侧室"][i]
                    s.birth_year = m.birth_year + (ss * 3) % 7
                else:
                    s.surname = SPOUSE_SURNAMES[(ss * 3 + 1) % len(SPOUSE_SURNAMES)]
                    s.given_name = f"婿{ss:04d}"
                    s.type = "正配"  # 女儿配偶名分固定正配（与后端 spouseTypeForOwner 一致）
                    s.birth_year = m.birth_year - 4 + (ss * 3) % 7
                s.name = s.surname + s.given_name
                s.sort_order = i + 1

                # 卒年：多段婚姻的前两任故意早卒（体现丧偶/继配/婚次）
                if nsp > 1 and i == 0:
                    dy = min(m.birth_year + 35 + (ss % 8), ALIVE_CUTOFF - 1)
                elif nsp > 2 and i == 1:
                    dy = min(m.birth_year + 55 + (ss % 8), ALIVE_CUTOFF - 1)
                else:
                    dy = s.birth_year + (50 + (ss * 17) % 36)
                if dy > ALIVE_CUTOFF:
                    dy = None
                s.death_year = dy

                # 婚姻状态：显式 + 留空（留空由后端按卒年自动推丧偶/在婚）
                if dy is not None:
                    if nsp > 1 and i == 0:
                        s.marital_status = "丧偶"
                    elif ss % 2 == 0:
                        s.marital_status = "丧偶"
                    else:
                        s.marital_status = ""
                    if ss % 97 == 0:
                        s.marital_status = "未详"
                else:
                    if nsp > 1 and i == nsp - 1:
                        s.marital_status = "在婚"
                    elif ss % 2 == 0:
                        s.marital_status = "在婚"
                    else:
                        s.marital_status = ""
                    if ss % 113 == 0:
                        s.marital_status = "离婚"
                    elif (not is_wife) and i == 1 and ss % 2 == 0:
                        s.marital_status = "改嫁"
                    elif ss % 131 == 0:
                        s.marital_status = "未详"

                # 女儿配偶的入赘/女婿标记：少数显式标注，其余留空（显示按女婿兜底）
                if not is_wife and i == 0:
                    if m.id % 37 == 0:
                        s.son_in_law_type = "女婿"
                    elif m.id % 53 == 0:
                        s.son_in_law_type = "入赘"
                    else:
                        s.son_in_law_type = ""
                else:
                    s.son_in_law_type = ""

                self.spouses.append(s)
                m.spouses.append(s)

        # 配偶 id 按创建顺序固定
        for i, s in enumerate(self.spouses, 1):
            s.id = i

    # ---- 父母字段 + 无嗣标记 ----
    def link_parents(self):
        # 子女的 mother_spouse_id 指向父亲某一任配偶（按长幼轮换母亲，便于分组）
        for f in self.members:
            if not f.children:
                continue
            kids = sorted(f.children, key=lambda c: (c.birth_year, c.birth_month, c.birth_day, c.serial))
            for idx, c in enumerate(kids):
                if c.is_ruzhu_child:
                    continue
                if f.spouses:
                    c.mother_spouse = f.spouses[idx % len(f.spouses)]
        # 无嗣标记：有女无子的父亲（第 7~32 世）标 no_heir=1；后续过继/招赘会清掉
        for g in range(7, MAX_GEN):
            for m in self.planned_by_gen.get(g, []):
                if m.gender == 1 and not any(c.gender == 1 for c in m.children):
                    m.no_heir = 1
        # 外纪旁系无子也标一下（方便验证无嗣标记）
        for m in self.members:
            if m.record_type == "外纪" and m.gender == 1 and not m.children:
                m.no_heir = 1

    # ---- 过继 / 兼祧 / 嗣祖 / 养父 ----
    def build_adoptions(self):
        # 候选池：无子的内纪男性（排除已招赘的岳父，避免一人兼两用）
        zero_sons = defaultdict(list)
        for g in range(7, MAX_GEN):
            for m in self.planned_by_gen.get(g, []):
                if m.gender == 1 and m not in self.ruzhu_fathers \
                        and not any(c.gender == 1 for c in m.children):
                    zero_sons[g].append(m)
        for g in zero_sons:
            zero_sons[g].sort(key=lambda m: m.serial)
            self.target_pool[g] = deque(zero_sons[g])

        def take_target(g):
            pool = self.target_pool.get(g)
            if not pool:
                raise RuntimeError(f"第 {g} 世承嗣目标池已空")
            return pool.popleft()

        def add_adoption(member, father, kind, sort_order=0, mother_spouse=None):
            self._adoption_id += 1
            a = Adoption()
            a.id = self._adoption_id
            a.member = member
            a.father = father
            a.kind = kind
            a.mother_spouse = mother_spouse
            a.sort_order = sort_order
            self.adoptions.append(a)
            member.adoptions.append(a)
            return a

        def kids_sorted(m):
            return sorted(m.children, key=lambda c: (c.birth_year, c.birth_month, c.birth_day, c.serial))

        # 出继（单嗣父）：优先挑「两兄弟中的次子」，长房留香火
        def add_chuji(g):
            cands = []
            for f in self.planned_by_gen.get(g - 1, []):
                if f.gender != 1:
                    continue
                sons = [c for c in kids_sorted(f) if c.gender == 1]
                if len(sons) == 2:
                    cands.append(sons[1])
            cands.sort(key=lambda m: m.serial)
            c = next(x for x in cands if x not in self.used_adoptees)
            a_father = take_target(g - 1)
            self.used_adoptees.add(c)
            c.clan_type = "嗣子"
            a_father.no_heir = 0
            add_adoption(c, a_father, "嗣父", 0, a_father.spouses[0] if a_father.spouses else None)

        # 兼祧：2/3 条嗣父；子女按 lineage_adoption_id 分房，其余归生父房
        def add_jiantiao(g, n_ads):
            cands = [m for m in self.planned_by_gen.get(g, [])
                     if m.gender == 1 and m not in self.used_adoptees
                     and len(m.children) >= n_ads]
            cands.sort(key=lambda m: m.serial)
            if not cands:
                raise RuntimeError(f"第 {g} 世找不到可兼祧（>= {n_ads} 子女）的人")
            c = cands[0]
            self.used_adoptees.add(c)
            c.clan_type = "兼祧"
            targets = [take_target(g - 1) for _ in range(n_ads)]
            ads = []
            for i, t in enumerate(targets):
                t.no_heir = 0
                ads.append(add_adoption(c, t, "嗣父", i, t.spouses[0] if t.spouses else None))
            kids = kids_sorted(c)
            birth_line_n = len(kids) - n_ads
            for k in kids[:birth_line_n]:
                k.lineage_side = "生父"
                k.lineage_adoption_id = 0
            for i, k in enumerate(kids[birth_line_n:birth_line_n + n_ads]):
                k.lineage_side = "嗣父"
                k.lineage_adoption_id = ads[i].id

        # 养父
        def add_yangfu(g):
            cands = [m for m in self.planned_by_gen.get(g, [])
                     if m.gender == 1 and m not in self.used_adoptees]
            cands.sort(key=lambda m: m.serial)
            c = cands[0]
            self.used_adoptees.add(c)
            c.clan_type = "养子"
            a_father = take_target(g - 1)
            a_father.no_heir = 0
            add_adoption(c, a_father, "养父", 0, a_father.spouses[0] if a_father.spouses else None)

        # 嗣祖（嗣孙）：本人仍挂生父，只在 member_adoptions 里多一条 kind=嗣祖
        def add_sizu(g, n):
            cands = [m for m in self.planned_by_gen.get(g, [])
                     if m.father is not None and m not in self.used_adoptees]
            # 优先男性，便于行传显示
            cands.sort(key=lambda m: (0 if m.gender == 1 else 1, m.serial))
            if not cands:
                raise RuntimeError(f"第 {g} 世找不到可嗣祖的人")
            c = cands[0]
            self.used_adoptees.add(c)
            for i in range(n):
                t = take_target(g - 2)
                t.no_heir = 0
                add_adoption(c, t, "嗣祖", i, None)

        # 按世代顺序处理（保证目标池的消耗顺序固定、可复现）
        for g in range(9, MAX_GEN - 1):
            n_chuji = 2 if 10 <= g <= 22 else 1
            for _ in range(n_chuji):
                add_chuji(g)
            if g in JIANTIAO_GENS:
                add_jiantiao(g, 3 if g in JIANTIAO_THREE else 2)
            if g in YANGFU_GENS:
                add_yangfu(g)
            if g in SIZU_GENS:
                add_sizu(g, 2 if g in SIZU_MULTI else 1)

        # 招赘岳父：有赘婿续房，不标无嗣
        for f in self.ruzhu_fathers:
            f.no_heir = 0

    # ---- 排行（同父子女内唯一：行一/行二/行三…）----
    def assign_ranks(self):
        for f in self.members:
            if not f.children:
                continue
            kids = sorted(f.children, key=lambda c: (c.birth_year, c.birth_month, c.birth_day, c.serial))
            for i, c in enumerate(kids, 1):
                c.rank = "行" + cn_num(i)
        # 少量失联标记
        for m in self.members:
            if m.id % 811 == 0 and m.gen not in (0, MAX_GEN):
                m.lost_contact = 1

    # ---- 生成完整数据 ----
    def build(self):
        self.build_members()
        self.assign_ids_and_names()
        self.build_spouses()
        self.link_parents()
        self.build_adoptions()
        self.assign_ranks()
        return self


# ────────────────────────── 写库 ──────────────────────────

MEMBER_COLS = [
    "id", "generation", "surname", "given_name", "name", "generation_word", "rank",
    "gender", "father_id", "mother_id", "mother_spouse_id", "clan_type", "record_type",
    "birth_calendar", "birth_gregorian", "death_calendar", "death_gregorian", "lifespan",
    "no_heir", "lost_contact", "lineage_side", "lineage_adoption_id",
]
SPOUSE_COLS = [
    "id", "member_id", "surname", "given_name", "name", "type", "marital_status",
    "sort_order", "son_in_law_type", "birth_calendar", "birth_gregorian",
    "death_calendar", "death_gregorian",
]
ADOPTION_COLS = ["id", "member_id", "father_id", "kind", "mother_id", "mother_spouse_id", "note", "sort_order"]


def insert_all(conn: sqlite3.Connection, b: Builder):
    cur = conn.cursor()
    # 清理旧测试数据（只清与成员相关的表，保留 users/settings 表结构）
    for tbl in ("member_adoptions", "spouse_bio_entries", "member_bio_entries",
                "member_sources", "edit_drafts", "entity_versions", "spouses", "members",
                "generation_words"):
        cur.execute(f"DELETE FROM {tbl}")
    cur.execute("DELETE FROM sqlite_sequence WHERE name IN "
                "('members','spouses','member_adoptions','generation_words')")

    # 16 字派语写进 generation_words（branch 为空=全族通用，start_generation=1）
    cur.execute(
        "INSERT INTO generation_words (branch, poem, words_array, start_generation) VALUES (?,?,?,?)",
        ("", POEM, json.dumps(WORDS, ensure_ascii=False), 1),
    )

    # settings：家族姓氏/堂号/始祖等（不碰 enc_key / db_instance_id / version）
    settings = {
        "family_surname": FAMILY_SURNAME,
        "family_name": FAMILY_NAME,
        "tanghao": "陇西堂",
        "junwang": "陇西郡",
        "zuji": "陇西成纪",
        "shizu_name": "",
        "shizu_bio": "2000 人性能测试库：第 1 世始祖，字辈「德」。",
        "shiqianzu_name": "",
        "shiqianzu_place": "福建泉州安溪",
        "allow_foreign_surname": "0",
        "date_display_mode": "auto",
    }

    # 成员
    rows = []
    for m in b.members:
        rows.append((
            m.id, m.gen, m.surname, m.given_name, m.name, m.generation_word, m.rank,
            m.gender,
            m.father.id if m.father else 0,
            m.mother.id if m.mother else 0,
            m.mother_spouse.id if m.mother_spouse else 0,
            m.clan_type, m.record_type,
            "solar", date_str(m.birth_year, m.birth_month, m.birth_day),
            "solar",
            date_str(m.death_year, m.death_month, m.death_day) if m.death_year else "",
            m.lifespan, m.no_heir, m.lost_contact,
            m.lineage_side, m.lineage_adoption_id,
        ))
    cur.executemany(
        f"INSERT INTO members ({','.join(MEMBER_COLS)}) VALUES ({','.join(['?'] * len(MEMBER_COLS))})",
        rows,
    )

    # 配偶
    rows = []
    for s in b.spouses:
        rows.append((
            s.id, s.member.id, s.surname, s.given_name, s.name, s.type, s.marital_status,
            s.sort_order, s.son_in_law_type,
            "solar", date_str(s.birth_year, 1 + (s.id * 5) % 12, 1 + (s.id * 11) % 28),
            "solar",
            date_str(s.death_year, 1 + (s.id * 3) % 12, 1 + (s.id * 5) % 28) if s.death_year else "",
        ))
    cur.executemany(
        f"INSERT INTO spouses ({','.join(SPOUSE_COLS)}) VALUES ({','.join(['?'] * len(SPOUSE_COLS))})",
        rows,
    )

    # 过继关系
    rows = []
    for a in b.adoptions:
        rows.append((
            a.id, a.member.id, a.father.id, a.kind, 0,
            a.mother_spouse.id if a.mother_spouse else 0, "", a.sort_order,
        ))
    cur.executemany(
        f"INSERT INTO member_adoptions ({','.join(ADOPTION_COLS)}) VALUES ({','.join(['?'] * len(ADOPTION_COLS))})",
        rows,
    )

    # 始祖名（member 已插入后再写 settings）
    founder = next(m for m in b.members if m.gen == 1)
    settings["shizu_name"] = founder.name
    settings["shiqianzu_name"] = founder.name
    for k, v in settings.items():
        cur.execute("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", (k, v))

    conn.commit()


# ────────────────────────── 校验 & 汇总 ──────────────────────────

def validate(conn: sqlite3.Connection):
    cur = conn.cursor()
    errs = []

    def one(sql, *args):
        return cur.execute(sql, args).fetchone()[0]

    n_members = one("SELECT COUNT(*) FROM members")
    if n_members < 2200:
        errs.append(f"成员数 {n_members} < 2200")
    max_gen = one("SELECT COALESCE(MAX(generation),0) FROM members")
    if max_gen != MAX_GEN:
        errs.append(f"最大世代 {max_gen} != {MAX_GEN}")
    per_gen = dict(cur.execute("SELECT generation, COUNT(*) FROM members GROUP BY generation"))
    for g in range(1, MAX_GEN + 1):
        if per_gen.get(g, 0) <= 0:
            errs.append(f"第 {g} 世没有人")
    if one("SELECT COUNT(*) FROM members WHERE record_type='内纪' AND generation < 1"):
        errs.append("存在内纪世代 < 1 的成员")
    if one("SELECT COUNT(*) FROM members WHERE record_type='外纪' AND generation < 0"):
        errs.append("存在外纪世代 < 0 的成员")

    # 每人至少 1 位配偶
    no_spouse = one("SELECT COUNT(*) FROM members m WHERE NOT EXISTS "
                    "(SELECT 1 FROM spouses s WHERE s.member_id = m.id)")
    if no_spouse:
        errs.append(f"{no_spouse} 位成员没有配偶")

    # 引用完整
    for col in ("father_id", "mother_id", "mother_spouse_id"):
        bad = one(f"SELECT COUNT(*) FROM members m WHERE m.{col} > 0 AND NOT EXISTS "
                  f"(SELECT 1 FROM {'spouses' if col == 'mother_spouse_id' else 'members'} x "
                  f"WHERE x.id = m.{col})")
        if bad:
            errs.append(f"{bad} 条 {col} 指向不存在的记录")
    if one("SELECT COUNT(*) FROM spouses s WHERE NOT EXISTS "
           "(SELECT 1 FROM members m WHERE m.id = s.member_id)"):
        errs.append("spouses.member_id 指向不存在的成员")
    if one("SELECT COUNT(*) FROM member_adoptions a WHERE a.father_id > 0 AND NOT EXISTS "
           "(SELECT 1 FROM members m WHERE m.id = a.father_id)"):
        errs.append("member_adoptions.father_id 指向不存在的成员")
    if one("SELECT COUNT(*) FROM member_adoptions a WHERE a.member_id > 0 AND NOT EXISTS "
           "(SELECT 1 FROM members m WHERE m.id = a.member_id)"):
        errs.append("member_adoptions.member_id 指向不存在的成员")
    if one("SELECT COUNT(*) FROM member_adoptions a WHERE a.mother_spouse_id > 0 AND NOT EXISTS "
           "(SELECT 1 FROM spouses s WHERE s.id = a.mother_spouse_id AND s.member_id = a.father_id)"):
        errs.append("member_adoptions.mother_spouse_id 不是嗣父的配偶")

    # 世代：father_id > 0 → 父 = 子 - 1；mother_id > 0 → 母 = 子 - 1
    bad = one("SELECT COUNT(*) FROM members c JOIN members f ON f.id = c.father_id "
              "WHERE f.generation <> c.generation - 1")
    if bad:
        errs.append(f"{bad} 位成员父子世代差不是 1")
    bad = one("SELECT COUNT(*) FROM members c JOIN members mo ON mo.id = c.mother_id "
              "WHERE mo.generation <> c.generation - 1")
    if bad:
        errs.append(f"{bad} 位成员母子世代差不是 1")
    # mother_spouse_id 必须是生父的配偶
    bad = one("SELECT COUNT(*) FROM members c JOIN spouses s ON s.id = c.mother_spouse_id "
              "WHERE c.father_id > 0 AND s.member_id <> c.father_id")
    if bad:
        errs.append(f"{bad} 条 mother_spouse_id 不是生父的配偶")

    # 婚次 sort_order：每位成员名下 1..N 连续不重复；正配永远排最前
    bad = one("SELECT COUNT(*) FROM (SELECT member_id, COUNT(*) c, COUNT(DISTINCT sort_order) d, "
              "MIN(sort_order) mn, MAX(sort_order) mx FROM spouses GROUP BY member_id "
              "HAVING c <> d OR mn <> 1 OR mx <> c)")
    if bad:
        errs.append(f"{bad} 位成员的配偶 sort_order 不是 1..N 连续")
    for mid, gender in cur.execute("SELECT id, gender FROM members").fetchall():
        rows = cur.execute("SELECT type, sort_order FROM spouses WHERE member_id=? ORDER BY sort_order", (mid,)).fetchall()
        if gender == 1:
            rank = {"正配": 1, "原配": 1, "继配": 2, "侧室": 3}
            vals = [rank.get(str(t).strip(), 4) for t, _ in rows]
            if vals != sorted(vals):
                errs.append(f"成员 {mid} 的配偶名分顺序不符合 正配→继配→侧室")
        else:
            if any(str(t).strip() != "正配" for t, _ in rows):
                errs.append(f"女性成员 {mid} 的配偶 type 不是正配")

    # 排行：同父不能重复（非空）
    bad = one("SELECT COUNT(*) FROM (SELECT father_id FROM members WHERE father_id > 0 "
              "GROUP BY father_id HAVING COUNT(*) <> COUNT(DISTINCT rank))")
    if bad:
        errs.append(f"{bad} 组同父子女 rank 重复")
    bad = one("SELECT COUNT(*) FROM members WHERE father_id > 0 AND COALESCE(rank,'') = ''")
    if bad:
        errs.append(f"{bad} 位有父成员 rank 为空")

    # 姓名唯一（成员 & 配偶）
    dup = one("SELECT COUNT(*) FROM (SELECT name FROM members GROUP BY name HAVING COUNT(*) > 1)")
    if dup:
        errs.append(f"成员姓名重复 {dup} 组")
    dup = one("SELECT COUNT(*) FROM (SELECT name FROM spouses GROUP BY name HAVING COUNT(*) > 1)")
    if dup:
        errs.append(f"配偶姓名重复 {dup} 组")

    # 字辈
    gw_count = one("SELECT COUNT(*) FROM generation_words")
    if gw_count < 1:
        errs.append("generation_words 为空")
    poem, words_arr = cur.execute(
        "SELECT poem, words_array FROM generation_words ORDER BY id LIMIT 1").fetchone()
    words = json.loads(words_arr)
    if len(poem) != 16 or len(words) != 16:
        errs.append(f"字辈不是 16 字（poem={len(poem)} words={len(words)}）")
    bad = one("SELECT COUNT(*) FROM members WHERE record_type='内纪' AND generation >= 1 "
              "AND generation_word NOT IN (SELECT value FROM json_each(?))", words_arr)
    if bad:
        errs.append(f"{bad} 位内纪成员 generation_word 不在字辈表里")
    # 与世代对应的字辈（循环）是否一致
    for g in range(1, MAX_GEN + 1):
        want = words[(g - 1) % 16]
        got = one("SELECT COUNT(*) FROM members WHERE record_type='内纪' AND generation=? "
                  "AND generation_word<>?", g, want)
        if got:
            errs.append(f"第 {g} 世有 {got} 人 generation_word != {want}")

    # 过继数量
    kinds = dict(cur.execute("SELECT kind, COUNT(*) FROM member_adoptions GROUP BY kind"))
    if kinds.get("嗣父", 0) < 40:
        errs.append(f"嗣父关系仅 {kinds.get('嗣父',0)} 条")
    if kinds.get("养父", 0) < 1:
        errs.append("没有养父关系")
    if kinds.get("嗣祖", 0) < 1:
        errs.append("没有嗣祖关系")
    jt = one("SELECT COUNT(*) FROM (SELECT member_id FROM member_adoptions WHERE kind='嗣父' "
             "GROUP BY member_id HAVING COUNT(*) >= 2)")
    if jt < 1:
        errs.append("没有兼祧（同人 >=2 条嗣父）")
    # 兼祧子女按房归属
    if one("SELECT COUNT(*) FROM members WHERE lineage_adoption_id > 0") < 1:
        errs.append("没有 lineage_adoption_id 分房子女")
    bad = one("SELECT COUNT(*) FROM members c JOIN member_adoptions a ON a.id = c.lineage_adoption_id "
              "WHERE a.member_id <> c.father_id")
    if bad:
        errs.append(f"{bad} 个 lineage_adoption_id 不是父亲的过继关系")

    # 入赘 / 外纪
    if one("SELECT COUNT(*) FROM members WHERE clan_type='入赘'") < 1:
        errs.append("没有 clan_type=入赘")
    if one("SELECT COUNT(*) FROM members WHERE record_type='外纪'") < 1:
        errs.append("没有 record_type=外纪")
    # 入赘者必须带子女，且子女有本谱女性生母
    bad = one("SELECT COUNT(*) FROM members u WHERE u.clan_type='入赘' AND NOT EXISTS "
              "(SELECT 1 FROM members c WHERE c.father_id = u.id)")
    if bad:
        errs.append(f"{bad} 位入赘者没有子女")
    if one("SELECT COUNT(*) FROM members WHERE record_type='内纪' AND generation>=1 "
           "AND (birth_lunar='' OR birth_era='')") > 0:
        # 仅提示（未 finalize 时为空；finalize 后内纪成员都应有）
        errs.append("部分内纪成员 birth_lunar/birth_era 仍为空（是否忘了 finalize？）")

    # 完整性
    if cur.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
        errs.append("PRAGMA integrity_check 不是 ok")

    if errs:
        raise AssertionError("数据校验失败：\n  - " + "\n  - ".join(errs))


def print_summary(conn: sqlite3.Connection):
    cur = conn.cursor()
    q = lambda sql, *a: cur.execute(sql, a).fetchall()
    one = lambda sql, *a: cur.execute(sql, a).fetchone()[0]

    print("\n================ 测试库汇总 ================")
    print("成员数:", one("SELECT COUNT(*) FROM members"))
    print("配偶数:", one("SELECT COUNT(*) FROM spouses"))
    print("过继关系:", one("SELECT COUNT(*) FROM member_adoptions"))
    print("最大世代:", one("SELECT MAX(generation) FROM members"))
    print("每代人数:")
    for g, n in q("SELECT generation, COUNT(*) FROM members GROUP BY generation ORDER BY generation"):
        print(f"  第{g:>2}世: {n}")
    print("性别:", dict(q("SELECT CASE gender WHEN 1 THEN '男' ELSE '女' END, COUNT(*) FROM members GROUP BY gender")))
    print("在世/已逝:", {
        "在世": one("SELECT COUNT(*) FROM members WHERE COALESCE(death_gregorian,'')=''"),
        "已逝": one("SELECT COUNT(*) FROM members WHERE COALESCE(death_gregorian,'')<>''"),
    })
    print("纪别:", dict(q("SELECT record_type, COUNT(*) FROM members GROUP BY record_type")))
    print("宗法:", dict(q("SELECT clan_type, COUNT(*) FROM members GROUP BY clan_type")))
    print("过继 kind:", dict(q("SELECT kind, COUNT(*) FROM member_adoptions GROUP BY kind")))
    print("兼祧人数:", one("SELECT COUNT(*) FROM (SELECT member_id FROM member_adoptions WHERE kind='嗣父' GROUP BY member_id HAVING COUNT(*)>=2)"))
    print("嗣祖人数:", one("SELECT COUNT(DISTINCT member_id) FROM member_adoptions WHERE kind='嗣祖'"))
    print("入赘人数:", one("SELECT COUNT(*) FROM members WHERE clan_type='入赘'"))
    print("外纪人数:", one("SELECT COUNT(*) FROM members WHERE record_type='外纪'"))
    print("每人配偶数分布:", dict(q("SELECT cnt, COUNT(*) FROM (SELECT member_id, COUNT(*) cnt FROM spouses GROUP BY member_id) GROUP BY cnt ORDER BY cnt")))
    print("女儿配偶 son_in_law_type:", dict(q("SELECT son_in_law_type, COUNT(*) FROM spouses WHERE son_in_law_type<>'' GROUP BY son_in_law_type")))
    print("婚姻状态分布:", dict(q("SELECT CASE marital_status WHEN '' THEN '（留空/自动）' ELSE marital_status END, COUNT(*) FROM spouses GROUP BY marital_status")))
    print("lineage_side:", dict(q("SELECT CASE lineage_side WHEN '' THEN '（空）' ELSE lineage_side END, COUNT(*) FROM members GROUP BY lineage_side")))
    print("lineage_adoption_id>0:", one("SELECT COUNT(*) FROM members WHERE lineage_adoption_id>0"))
    print("无嗣标记:", one("SELECT COUNT(*) FROM members WHERE no_heir=1"))
    print("失联标记:", one("SELECT COUNT(*) FROM members WHERE lost_contact=1"))
    print("字辈:", q("SELECT id, branch, poem, words_array, start_generation FROM generation_words"))
    print("派生字段: birth_lunar 已填", one("SELECT COUNT(*) FROM members WHERE birth_lunar<>''"),
          "/", one("SELECT COUNT(*) FROM members"),
          "  death_era 已填", one("SELECT COUNT(*) FROM members WHERE death_era<>''"),
          "/ 已逝", one("SELECT COUNT(*) FROM members WHERE COALESCE(death_gregorian,'')<>''"))
    print("家庭姓氏:", one("SELECT value FROM settings WHERE key='family_surname'"),
          " 家族名:", one("SELECT value FROM settings WHERE key='family_name'"))
    print("样本成员:", q("SELECT id,name,generation,generation_word,rank,father_id,clan_type FROM members ORDER BY id LIMIT 8"))
    print("============================================\n")


# ────────────────────────── 后端二进制 / 建表 / 派生 ──────────────────────────

def find_free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def run_backend_once(binary: str, datadir: str, webdir: str | None, logname: str):
    """启动后端直到 /api/health 可用，然后 SIGTERM。用于建表或跑 migrate/派生。"""
    os.makedirs(datadir, exist_ok=True)
    port = find_free_port()
    env = os.environ.copy()
    env.update({
        "FAMILY_TREE_DATA_DIR": datadir,
        "FAMILY_TREE_PORT": str(port),
        "FAMILY_TREE_HOST": "127.0.0.1",
        "FAMILY_TREE_ADMIN_USER": "admin",
        "FAMILY_TREE_ADMIN_PASS": "admin123",
        "FAMILY_TREE_WEB_DIR": webdir or os.path.join(datadir, "web"),
        "FAMILY_TREE_APP_DIR": os.path.join(datadir, "runtime"),
        "FAMILY_TREE_ENABLE_UPDATE": "false",
        "FAMILY_TREE_UPDATE_URL": "",
        "GIN_MODE": "release",
    })
    logpath = os.path.join(datadir, logname)
    log = open(logpath, "ab")
    proc = subprocess.Popen([binary], env=env, stdout=log, stderr=subprocess.STDOUT,
                            cwd=os.path.dirname(os.path.abspath(binary)))
    url = f"http://127.0.0.1:{port}/api/health"
    deadline = time.time() + 45
    ok = False
    try:
        while time.time() < deadline:
            if proc.poll() is not None:
                break
            try:
                with urllib.request.urlopen(url, timeout=1) as r:
                    if r.status == 200:
                        ok = True
                        break
            except Exception:
                time.sleep(0.25)
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=8)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=5)
        log.close()
    if not ok:
        tail = ""
        try:
            with open(logpath, "r", errors="replace") as f:
                tail = "".join(f.readlines()[-30:])
        except Exception:
            pass
        raise RuntimeError(f"后端启动失败（{logpath}）：\n{tail}")


def checkpoint_and_clean(dbpath: str):
    con = sqlite3.connect(dbpath)
    try:
        con.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        con.commit()
    finally:
        con.close()
    for suffix in ("-wal", "-shm"):
        p = dbpath + suffix
        if os.path.exists(p):
            try:
                os.remove(p)
            except OSError:
                pass


def schema_ok(dbpath: str) -> bool:
    if not os.path.exists(dbpath):
        return False
    try:
        con = sqlite3.connect(dbpath)
        names = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        con.close()
        return {"members", "spouses", "generation_words", "member_adoptions", "settings"} <= names
    except Exception:
        return False


def init_schema(binary: str, dbpath: str, webdir: str | None):
    tmp = tempfile.mkdtemp(prefix="zupu-seed-schema-")
    try:
        run_backend_once(binary, tmp, webdir, "init.log")
        src = os.path.join(tmp, "data", "familytree.db")
        if not os.path.exists(src):
            raise RuntimeError("后端建表后未找到 data/familytree.db")
        checkpoint_and_clean(src)
        os.makedirs(os.path.dirname(os.path.abspath(dbpath)), exist_ok=True)
        for suffix in ("-wal", "-shm"):
            p = dbpath + suffix
            if os.path.exists(p):
                os.remove(p)
        shutil.copy2(src, dbpath)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def finalize_derived(binary: str, dbpath: str, webdir: str | None):
    """把库放到临时数据目录跑一次后端 migrate（backfillLunarInfo 等），再拷回。"""
    tmp = tempfile.mkdtemp(prefix="zupu-seed-finalize-")
    try:
        ddir = os.path.join(tmp, "data")
        os.makedirs(ddir, exist_ok=True)
        workdb = os.path.join(ddir, "familytree.db")
        shutil.copy2(dbpath, workdb)
        run_backend_once(binary, tmp, webdir, "finalize.log")
        checkpoint_and_clean(workdb)
        for suffix in ("-wal", "-shm"):
            p = dbpath + suffix
            if os.path.exists(p):
                os.remove(p)
        shutil.copy2(workdb, dbpath)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


# ────────────────────────── main ──────────────────────────

def main():
    repo_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    ap = argparse.ArgumentParser(description="生成 2200+ 人 / 33 世的族谱测试库")
    ap.add_argument("--db", default=os.path.join(repo_root, "testdata", "familytree-2000.db"),
                    help="目标数据库文件（默认 testdata/familytree-2000.db）")
    ap.add_argument("--backend", default=os.environ.get("FAMILY_TREE_BACKEND", ""),
                    help="当前代码构建的后端二进制（首次建表与派生必须）")
    ap.add_argument("--webdir", default=os.path.join(repo_root, "frontend", "dist"),
                    help="前端 dist 目录（仅给后端启动时用，可为空目录）")
    ap.add_argument("--seed", type=int, default=SEED, help="保留参数（当前生成规则为确定性规则，不依赖随机数）")
    ap.add_argument("--recreate", action="store_true", help="删除已有库并重新建表（会覆盖 --db）")
    ap.add_argument("--no-finalize", action="store_true", help="跳过最后一遍后端派生（birth_lunar 等会为空）")
    ap.add_argument("--stats-only", action="store_true", help="不写库，仅打印现有库汇总")
    args = ap.parse_args()

    dbpath = os.path.abspath(args.db)
    backend = os.path.abspath(args.backend) if args.backend else ""

    if args.stats_only:
        con = sqlite3.connect(dbpath)
        try:
            print_summary(con)
            validate(con)
            print("校验通过 ✅")
        finally:
            con.close()
        return

    if (args.recreate or not schema_ok(dbpath)):
        if not backend or not os.path.exists(backend):
            sys.exit("目标库不存在/无表结构，且未提供可用的 --backend 二进制；无法按 db.go 建表。")
        print(f"[init] 用后端 migrate 建表 → {dbpath}")
        init_schema(backend, dbpath, args.webdir)

    builder = Builder().build()
    con = sqlite3.connect(dbpath)
    try:
        con.execute("PRAGMA busy_timeout=5000")
        insert_all(con, builder)
    finally:
        con.close()
    checkpoint_and_clean(dbpath)

    if not args.no_finalize:
        if not backend or not os.path.exists(backend):
            print("[warn] 未提供 --backend，跳过派生（birth_lunar/birth_era 等为空，后端首次启动会自动补）")
        else:
            print("[finalize] 启动后端跑 migrate/派生（backfillLunarInfo）…")
            finalize_derived(backend, dbpath, args.webdir)

    con = sqlite3.connect(dbpath)
    try:
        validate(con)
        print_summary(con)
        print("校验通过 ✅")
    finally:
        con.close()
    print(f"数据库路径: {dbpath}")
    print(f"生成脚本  : {os.path.abspath(__file__)}")
    print(f"固定种子  : {args.seed}（当前规则为确定性规则，结果与种子无关）")


if __name__ == "__main__":
    main()
