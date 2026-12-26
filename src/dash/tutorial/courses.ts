// チュートリアルのコースの並び。
import { hooks } from "../../core/hooks";
import { course1 } from "./course1";
import { course2 } from "./course2";
import { course3 } from "./course3";
import { course4 } from "./course4";
import { course5 } from "./course5";
import type { Course } from "./types";

export const COURSES: Course[] = [course1, course2, course3, course4, course5];
hooks.courses = COURSES;
