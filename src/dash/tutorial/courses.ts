// チュートリアルのコースの並び。
import { hooks } from "../../core/hooks";
import { course1 } from "./course1";
import { course2 } from "./course2";
import type { Course } from "./types";

export const COURSES: Course[] = [course1, course2];
hooks.courses = COURSES;
