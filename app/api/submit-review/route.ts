import { NextRequest, NextResponse } from "next/server";
import { Rating } from "ts-fsrs";
import { createClient } from "@/lib/supabase/server";
import { scheduleNextReview } from "@/lib/scheduler";

export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { conceptId, rating } = (await req.json()) as {
      conceptId: string;
      rating: Rating; // 1 = Again, 2 = Hard, 3 = Good, 4 = Easy
    };

    const { data: concept, error: fetchError } = await supabase
      .from("concepts")
      .select("id, fsrs_card, exams ( exam_date )")
      .eq("id", conceptId)
      .single();

    if (fetchError || !concept) {
      return NextResponse.json({ error: "Concept not found" }, { status: 404 });
    }

    const examObj = Array.isArray(concept.exams) ? concept.exams[0] : concept.exams;
    const examDate = examObj?.exam_date
      ? new Date(examObj.exam_date)
      : new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);

    // Revive stored date strings on the FSRS card
    const currentCard = {
      ...concept.fsrs_card,
      due: new Date(concept.fsrs_card.due),
      last_review: concept.fsrs_card.last_review
        ? new Date(concept.fsrs_card.last_review)
        : undefined,
    };

    const result = scheduleNextReview(currentCard, rating, examDate);

    const { error: updateError } = await supabase
      .from("concepts")
      .update({
        due: result.nextDue.toISOString(),
        fsrs_card: result.updatedCard,
      })
      .eq("id", conceptId);

    if (updateError) throw new Error(updateError.message);

    return NextResponse.json({
      success: true,
      mode: result.mode,
      intervalDays: result.intervalDays,
      nextDue: result.nextDue,
    });
  } catch (err: unknown) {
    console.error("Submit review error:", err);
    const message = err instanceof Error ? err.message : "Failed to save review";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
