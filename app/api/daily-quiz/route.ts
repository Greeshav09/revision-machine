import { NextResponse } from "next/server";
import { google } from "@ai-sdk/google";
import { generateObject } from "ai";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";

const QuizSchema = z.object({
  questions: z.array(
    z.object({
      conceptId: z.string(),
      courseName: z.string(),
      weekNumber: z.number(),
      topic: z.string(),
      question: z.string().describe("A clear, conceptual active-recall question testing deep understanding"),
      idealAnswer: z.string().describe("Concise, accurate model answer to reveal after the student responds"),
    })
  ),
});

export async function GET() {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const nowIso = new Date().toISOString();

    // Fetch due concepts across active courses, prioritizing oldest due dates
    const { data: dueConcepts, error } = await supabase
      .from("concepts")
      .select(`
        id,
        week_number,
        topic,
        chapter_ref,
        due,
        fsrs_card,
        courses!inner ( id, name, is_active, user_id ),
        exams ( id, name, exam_date )
      `)
      .eq("courses.user_id", user.id)
      .eq("courses.is_active", true)
      .lte("due", nowIso)
      .order("due", { ascending: true })
      .limit(12);

    if (error) throw new Error(error.message);

    if (!dueConcepts || dueConcepts.length === 0) {
      return NextResponse.json({ questions: [], message: "All caught up for today!" });
    }

    // Interleave: shuffle pool and pick up to 5 concepts across different weeks/topics
    const shuffled = [...dueConcepts].sort(() => Math.random() - 0.5).slice(0, 5);

    const promptInput = shuffled.map((c) => {
      const courseObj = Array.isArray(c.courses) ? c.courses[0] : c.courses;
      return {
        conceptId: c.id,
        courseName: courseObj?.name || "Course",
        weekNumber: c.week_number,
        topic: c.topic,
        chapterRef: c.chapter_ref || "N/A",
      };
    });

    const { object } = await generateObject({
      model: google("gemini-2.5-flash"),
      schema: QuizSchema,
      prompt: `Generate exactly one sharp active-recall study question and concise model answer for each of the following 5 concepts. 
      Avoid simple yes/no questions—ask "why", "how", or scenario questions that test real exam readiness.
      Keep each conceptId identical to the input.

      Concepts:
      ${JSON.stringify(promptInput, null, 2)}`,
    });

    return NextResponse.json({ questions: object.questions });
  } catch (err: unknown) {
    console.error("Daily quiz error:", err);
    const message = err instanceof Error ? err.message : "Failed to generate quiz";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
