import { NextRequest, NextResponse } from "next/server";
import { google } from "@ai-sdk/google";
import { generateObject } from "ai";
import { z } from "zod";
import { PDFParse } from "pdf-parse";
import { createClient } from "@/lib/supabase/server";
import { createInitialConceptCard } from "@/lib/scheduler";

const SyllabusSchema = z.object({
  courseName: z.string().describe("Full course code and title, e.g., BIO 101: Intro to Biology"),
  exams: z.array(
    z.object({
      name: z.string().describe("Exam name, e.g., Midterm 1, Midterm 2, Final Exam"),
      examDate: z.string().describe("YYYY-MM-DD format. Infer year from syllabus context."),
    })
  ),
  weeklyTopics: z.array(
    z.object({
      weekNumber: z.number().describe("Week number (1, 2, 3...)"),
      topic: z.string().describe("Core concept or lecture topic covered that week"),
      chapterRef: z.string().optional().describe("Assigned textbook chapter(s), if listed"),
      targetExamName: z.string().describe("Which exam from the exams list covers this topic"),
    })
  ),
});

export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: "Please log in first." }, { status: 401 });
    }

    const formData = await req.formData();
    const file = formData.get("file") as File | null;

    if (!file) {
      return NextResponse.json({ error: "No syllabus PDF uploaded." }, { status: 400 });
    }

    const arrayBuffer = await file.arrayBuffer();
    const parser = new PDFParse({ data: new Uint8Array(arrayBuffer) });
    const parsedPdf = await parser.getText();
    await parser.destroy();

    if (!parsedPdf.text || parsedPdf.text.trim().length < 50) {
      return NextResponse.json(
        { error: "Could not read text from this PDF. Make sure it is not a scanned image." },
        { status: 400 }
      );
    }

    const { object: extracted } = await generateObject({
      model: google("gemini-2.5-flash"),
      schema: SyllabusSchema,
      prompt: `Extract the course name, all exam dates, and weekly lecture topics from this class syllabus. 
      Map each weekly topic to the exam that tests it (usually the next chronological exam, or the Final Exam if after the last midterm).
      If no explicit exams are listed, create one entry called "Final Exam" 14 weeks from today (${new Date().toISOString().split("T")[0]}).
      
      Syllabus text:
      ${parsedPdf.text.slice(0, 30000)}`,
    });

    const { data: course, error: courseError } = await supabase
      .from("courses")
      .insert({
        user_id: user.id,
        name: extracted.courseName,
        is_active: true,
      })
      .select()
      .single();

    if (courseError || !course) {
      throw new Error(courseError?.message || "Failed to save course");
    }

    const examIdMap = new Map<string, string>();
    for (const exam of extracted.exams) {
      const { data: savedExam, error: examError } = await supabase
        .from("exams")
        .insert({
          course_id: course.id,
          name: exam.name,
          exam_date: exam.examDate,
        })
        .select()
        .single();

      if (!examError && savedExam) {
        examIdMap.set(exam.name.toLowerCase(), savedExam.id);
      }
    }

    const fallbackExamId = Array.from(examIdMap.values())[0] || null;
    const now = new Date();

    const conceptRows = extracted.weeklyTopics.map((item) => {
      const matchedExamId =
        examIdMap.get(item.targetExamName.toLowerCase()) || fallbackExamId;

      return {
        course_id: course.id,
        exam_id: matchedExamId,
        week_number: item.weekNumber,
        topic: item.topic,
        chapter_ref: item.chapterRef || null,
        due: now.toISOString(),
        fsrs_card: createInitialConceptCard(now),
      };
    });

    const { error: conceptsError } = await supabase
      .from("concepts")
      .insert(conceptRows);

    if (conceptsError) {
      throw new Error(conceptsError.message);
    }

    return NextResponse.json({
      success: true,
      course,
      examsCount: extracted.exams.length,
      conceptsCount: conceptRows.length,
    });
  } catch (err: unknown) {
    console.error("Syllabus parse error:", err);
    const message = err instanceof Error ? err.message : "Failed to parse syllabus";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
