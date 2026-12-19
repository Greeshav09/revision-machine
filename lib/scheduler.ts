import {
  fsrs,
  createEmptyCard,
  generatorParameters,
  Rating,
  Grade,
  Card,
} from "ts-fsrs";

// Configure FSRS with 90% target retention
const f = fsrs(generatorParameters({ request_retention: 0.9 }));

export type StudyMode = "EXAM_PREP" | "MAINTENANCE";

export interface ScheduleResult {
  updatedCard: Card;
  nextDue: Date;
  mode: StudyMode;
  intervalDays: number;
}

/**
 * Creates a brand-new spaced-repetition card when a syllabus concept is imported.
 */
export function createInitialConceptCard(startDate: Date = new Date()): Card {
  return createEmptyCard(startDate);
}

/**
 * Calculates the next review date based on user confidence rating:
 * - Rating.Again (1): Forgot / Wrong
 * - Rating.Hard (2): Guessed / Struggled
 * - Rating.Good (3): Knew it with normal effort
 * - Rating.Easy (4): Instant recall
 *
 * Automatically switches between:
 * 1. EXAM_PREP: Caps intervals so the student reviews at least 48h before the exam.
 * 2. MAINTENANCE: Once the exam passes, allows intervals to stretch up to 60 days.
 */
export function scheduleNextReview(
  currentCard: Card,
  rating: Rating,
  examDate: Date,
  now: Date = new Date()
): ScheduleResult {
  const schedulingCards = f.repeat(currentCard, now);
  const nextCard = schedulingCards[rating as Grade].card;

  const msPerDay = 1000 * 60 * 60 * 24;
  const daysUntilExam = Math.ceil(
    (examDate.getTime() - now.getTime()) / msPerDay
  );

  // Mode 1: Exam Prep (exam is still ahead)
  if (daysUntilExam > 0) {
    // Target finishing final review at least 2 days (48 hours) before the exam
    const safeBufferDays = Math.max(1, daysUntilExam - 2);
    const cappedInterval = Math.min(nextCard.scheduled_days, safeBufferDays);

    const cappedDue = new Date(now.getTime() + cappedInterval * msPerDay);
    nextCard.due = cappedDue;

    return {
      updatedCard: nextCard,
      nextDue: cappedDue,
      mode: "EXAM_PREP",
      intervalDays: cappedInterval,
    };
  }

  // Mode 2: Maintenance / Evergreen (exam has passed, keep alive for cumulative finals)
  const maxMaintenanceDays = 60;
  const maintenanceInterval = Math.min(
    Math.max(nextCard.scheduled_days, 7),
    maxMaintenanceDays
  );
  const maintenanceDue = new Date(
    now.getTime() + maintenanceInterval * msPerDay
  );
  nextCard.due = maintenanceDue;

  return {
    updatedCard: nextCard,
    nextDue: maintenanceDue,
    mode: "MAINTENANCE",
    intervalDays: maintenanceInterval,
  };
}
