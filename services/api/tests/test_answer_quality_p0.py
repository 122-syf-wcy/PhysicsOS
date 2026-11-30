"""Frozen public acceptance cases for independently delivering the P0 gate."""
from __future__ import annotations

import hashlib
import json
from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

from physicsos_api.agent.workflows import build_tutor_graph
from physicsos_api.agent_os.subagents import run_specialist_subagent
from physicsos_api.config import Settings
from physicsos_api.schemas import Actor, Citation


def base_context():
    @asynccontextmanager
    async def sessions():
        yield None

    return dict(actor=Actor(account_id="teacher", owner_key="test:teacher", school_id="test", username="teacher", role="TEACHER"),
                owner_guard=SimpleNamespace(is_owner_active=AsyncMock(return_value=True)),
                database=SimpleNamespace(sessions=sessions), settings=Settings(), session_id="s", run_id="r",
                request_id="r", reasoning_effort="high", slash_command="/verify")


@pytest.mark.asyncio
async def test_wrong_acceleration_is_corrected_or_explicitly_disputed():
    ctx = base_context()
    question = "一个质量为 2 kg 的物体受到 6 N 的合力，求加速度大小。"
    evidence = [{"id":"newton-second-law", "kind":"rule", "passed":True, "message":"F = ma"}]
    provenance = dict(sceneId="q1",sceneRevision=1,engineId="engine-mechanics",engineVersion="1.0.0",
                      verifierId="physics-verifier", verificationLevel="RULE_VERIFIED", evidence=evidence)
    solve = dict(status="solved",sceneId="q1",revision=1,verification={"status":"passed","checks":evidence,"errors":[]},
                 answers=[{"key":"acceleration", "label":"加速度", "symbol":"a", "value":"3", "unit":"m/s^2", "provenance":provenance}])
    ctx['physics'] = SimpleNamespace(enabled=True, solve_question=AsyncMock(return_value=solve))
    ctx['teacher_text'] = question
    state = await build_tutor_graph(ctx['settings'], None).ainvoke({"cursor":"answer","solve_result":solve,
        "messages":[HumanMessage(content=question), AIMessage(content="因此加速度 a = 12 m/s²。") ]}, context=ctx)
    final = state['final']
    assert ('3' in final and '12' not in final) or (any(s in final for s in ('冲突','不一致','有误','错误')) and not state['verification'].get('passed')), (final, state['verification'])


@pytest.mark.asyncio
async def test_timeout_is_not_a_successful_critic_result():
    model = SimpleNamespace(ainvoke=AsyncMock(side_effect=TimeoutError('synthetic offline timeout')))
    result = await run_specialist_subagent(role='physics_critic',task='逐项复核受力方程。',models=SimpleNamespace(get_chat_model=Mock(return_value=model)))
    assert result['status'] in {'timeout','failed','unavailable'} and 'PASS' not in result['summary'], result


@pytest.mark.asyncio
async def test_optics_source_does_not_support_newtons_law():
    ctx = base_context()
    quote = '凸透镜能使平行于主光轴的近轴光线会聚。'
    source = Citation(document_id='optics',document_revision=1,chunk_id='lens',content_sha256=hashlib.sha256(quote.encode()).hexdigest(),anchor='p1',quote=quote)
    ctx['retriever'] = SimpleNamespace(resolve_citations=AsyncMock(return_value=[source]))
    text = '对物块，合力等于质量与加速度的乘积。'
    for suffix in ('', ' [cite:lens]'):
        state = await build_tutor_graph(ctx['settings'], None).ainvoke({'cursor':'answer','messages':[
            HumanMessage(content='牛顿第二定律是什么？'),
            ToolMessage(name='knowledge_retrieve',tool_call_id='t',content=json.dumps([{'citation':source.model_dump(mode='json',by_alias=True)}])),
            AIMessage(content=text+suffix)]},context=ctx)
        assert state['final_kind'] != 'supported' and not state['verification'].get('passed'), (state['final_kind'], state['verification'])
