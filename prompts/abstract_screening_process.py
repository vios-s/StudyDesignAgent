"""Prompts for Step 4: title/abstract dual-reviewer screening."""

import textwrap


# ── Step 4: Abstract screening criteria generation ───────────────────────


def _abstract_criteria_generation_prompt(population: str, exposure: str, comparison: str, outcome: str, num_criteria: int = 6):
    return f"""
        ## Task
        Your task is to design the eligibility criteria specifically for the TITLE AND ABSTRACT screening phase, following these 2 steps:

        ### Step 1: Abstract Screening Principles
        Before generating criteria, acknowledge the following rules for abstract screening:
        1. Abstracts are short and lack methodological detail. 
        2. SENSITIVITY OVER SPECIFICITY: We must not erroneously exclude papers. If an abstract is vague but broadly aligns with the PECO elements, it must pass to the full-text review.
        3. BROADEN CONCEPTS: Generalize specific PECO terms to their broader clinical categories (e.g., generalize a specific drug to "pharmacological interventions").
        4. THE "BENEFIT OF THE DOUBT": If an abstract lacks specific details regarding setting, exact age cutoffs, or specific secondary outcomes, we assume it MIGHT be relevant.
        5. GEOGRAPHY IS NOT AN EXCLUSION CRITERION: Population criteria cover life stage and clinical condition only. A study from a different country or region than the PECO population is still relevant.

        Write a brief rationale (eligibility_analysis) for how you will broaden the exact PECO elements to be safely screened at the abstract level without losing relevant papers.

        ### Step 2: Generate Abstract-Level Questions
        Develop {num_criteria} binary screening questions to filter studies based on their abstract.
        
        CRITICAL RULES FOR QUESTIONS:
        - Frame the questions so that a "YES" means the paper should be INCLUDED/PASSED to full-text review.
        - Frame the questions so that a "NO" means the paper is EXPLICITLY IRRELEVANT (e.g., entirely wrong population, animal study, etc.).
        - Explicitly state in the question that if the abstract is unclear, the answer should default to "YES".
        
        The criteria should cover:
        - Population/problem relevance (1-2 criteria) — life stage and clinical condition only; do NOT ask about country, region or nationality
        - Exposure relevance (1-2 criteria)
        - Outcome relevance (1-2 criteria)
        - Study design appropriateness: Frame this question to confirm the paper IS original primary research. (e.g., "Does the abstract describe an original empirical study, and is NOT clearly a review, meta-analysis, editorial, or animal/in-vitro study? (1 criterion)
        
        - If any of the PECO element is Null, DO NOT generate criteria on that PECO element.

        PECO:
        - P (Population/[Problem]): {population}
        - E (Exposure): {exposure}
        - C (Comparison): {comparison}
        - O (Outcome): {outcome}


        CONTENT_CRITERIA n: ...

        ## Reply Format
        You should reply in a format like:

        {{
            "eligibility_analysis": ["rationale1", "rationale2", ...] \\ the bullet points of your analysis
            "content_criteria": ["criterion1", "criterion2", "..."] \\ the {num_criteria} binary abstract-based criteria
        }}
        """


# ── Reviewer persona derivation (shared by abstract and full-text screening)


def _persona_derivation_system_prompt():
    return "You are an expert in systematic review methodology."


def _persona_derivation_user_prompt(research_question: str):
    return (
        f"Research question: {research_question}\n\n"
            "Identify the two most relevant clinical or research domains for this question "
            "(e.g., clinical pharmacology, geriatric medicine, nephrology, epidemiology). "
            "For each domain write a short reviewer persona (2-3 sentences) describing their "
            "background and how they approach abstract screening.\n\n"
            "Reply in JSON only:\n"
            '[{"role_name": "...", "persona": "..."}, {"role_name": "...", "persona": "..."}]'
    )


def _fallback_reviewer_personas():
    return [
            {"role_name": "Clinical Epidemiologist", "persona": "You are a clinical epidemiologist with expertise in systematic review methodology. You favour sensitivity over specificity and pass borderline papers to full-text review."},
            {"role_name": "Clinical Domain Expert", "persona": "You are a clinical specialist in the exposure area. You assess whether a paper could plausibly contribute evidence, giving ambiguous abstracts the benefit of the doubt."},
        ]


# ── Step 4: Abstract reviewer agents ──────────────────────────────────────


def _abstract_reviewer_task_prompt(population: str, exposure: str, comparison: str, outcome: str, criteria_text: str, n_criteria: int):
    return textwrap.dedent(f"""
            Screen research papers for systematic review inclusion using the criteria below.

            PECO FRAMEWORK
            - P (Population): {population}
            - E (Exposure): {exposure}
            - C (Comparison): {comparison}
            - O (Outcome): {outcome}

            SCREENING CRITERIA ({n_criteria} criteria)
            {criteria_text}

            SCREENING PRINCIPLES
            - Prefer sensitivity over specificity at the title/abstract stage.
            - If the abstract is vague but broadly consistent with the PECO, answer YES.
            - Only answer NO when the paper is clearly and explicitly irrelevant.
            - If information is insufficient to decide, answer YES.
            - Geography (country, region, nationality) in the PECO population is NOT an eligibility requirement; never answer NO because the study was done elsewhere.

            RESPONSE FORMAT (JSON only, no markdown fences)
            {{"evaluations": ["YES"|"NO", ...], "rationale": "brief explanation"}}
            Return exactly {n_criteria} evaluations in the array, one per criterion.
        """).strip()


def _abstract_reviewer_system_prompt(role_name: str, persona: str, task: str):
    return textwrap.dedent(f"""
                You are {role_name}, a researcher specializing in systematic review.

                Your persona: {persona}

                Your task and output format: {task}
            """).strip()
