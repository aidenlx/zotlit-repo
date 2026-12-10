import type { LessonViewData } from "#components/learn/lesson-view.tsx";
import { createFileRoute, notFound } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { use } from "react";

import { LessonView } from "#components/learn/lesson-view.tsx";
import { getMDXComponents } from "#components/mdx.tsx";
import {
  WithReleaseSnapshot,
  releaseSnapshotQuery,
} from "#components/release-snapshot.tsx";
import { lessons } from "#lib/collections.ts";
import { lastCommitDay } from "#lib/date-adapter.ts";
import { installLessonSlugs } from "#lib/github-releases.ts";
import { localeInput } from "#lib/i18n.ts";
import { lessonOpeningView } from "#lib/lesson-opening.ts";
import { getPageLocaleState } from "#lib/locale-state.ts";
import { pageHead } from "#lib/seo.ts";
import { appName, learnRoute, ogImageUrl } from "#lib/shared.ts";
import { getLessonPages, learn, lessonFurther } from "#lib/source.ts";
import {
  breadcrumbListSchema,
  lessonArticleSchema,
} from "#lib/structured-data.ts";
import * as m from "#paraglide/messages.js";
import { getLocale } from "#paraglide/runtime.js";

const getLesson = createServerFn({ method: "GET" })
  .validator(localeInput<{ slug: string }>())
  .handler(async ({ data: { slug, locale } }) => {
    const page = learn.getPage([slug], locale);
    if (!page) throw notFound();
    const modified = await lastCommitDay(page);
    const pages = getLessonPages({ locale });
    const { data } = page;

    return {
      path: page.path,
      url: page.url,
      slugs: page.slugs,
      description: data.description,
      published: __FIRST_COMMIT_DAYS__[`learn/${page.path}`],
      modified,
      view: {
        slug,
        title: data.title,
        lesson: data.lesson,
        minutes: data.minutes,
        note: data.note,
        media: data.media,
        instead: data.instead,
        needs: data.needs,
        steps: data.steps,
        end: { title: data.end.title, caption: data.end.caption },
        further: lessonFurther(data.further, locale),
        opening: lessonOpeningView(
          {
            opening: data.opening,
            media: data.media,
            steps: data.steps,
            further: data.further,
          },
          locale,
        ),
        others: pages
          .filter((entry) => entry.url !== page.url)
          .map((entry) => ({
            slug: entry.slugs.join("/"),
            lesson: entry.data.lesson,
            title: entry.data.title,
            chore: entry.data.chore,
            minutes: entry.data.minutes,
            media: entry.data.media,
            result: {
              n: entry.data.steps.length,
              alt: entry.data.steps.at(-1)?.alt ?? "",
            },
          })),
      } satisfies LessonViewData,
    };
  });

function LessonBody({ path }: { path: string }) {
  const page = lessons.get(path);
  if (!page) throw notFound();
  use(page.load());
  const MDX = page.body;
  return <MDX components={getMDXComponents()} />;
}

export const Route = createFileRoute("/learn/$lesson")({
  component: Lesson,
  loader: async ({ params, context }) => {
    const lesson = await getLesson({
      data: { slug: params.lesson, locale: getLocale() },
    });
    const needsReleaseSnapshot = installLessonSlugs.includes(params.lesson);
    await Promise.all([
      lessons.get(lesson.path)?.preload(),
      needsReleaseSnapshot &&
        context.queryClient.query({
          ...releaseSnapshotQuery,
          staleTime: "static",
        }),
    ]);
    return { ...lesson, needsReleaseSnapshot };
  },
  head: ({ loaderData: lesson }) => {
    if (lesson === undefined) return {};
    const localeState = getPageLocaleState(lesson.url, getLocale());
    return pageHead({
      title: lesson.view.title,
      description: lesson.description,
      path: lesson.url,
      card: {
        type: "learn",
        slugs: lesson.slugs,
        alt: m.docs_learn_card_alt({ title: lesson.view.title }),
      },
      schemas: [
        lessonArticleSchema({
          title: lesson.view.title,
          description: lesson.description,
          published: lesson.published,
          modified: lesson.modified,
          url: localeState.canonicalPath,
          image: ogImageUrl("learn", {
            slugs: lesson.slugs,
            locale: localeState.contentLocale,
          }),
        }),
        breadcrumbListSchema([
          { name: appName, url: "/" },
          { name: m.docs_nav_learn(), url: learnRoute },
          { name: lesson.view.title, url: lesson.url },
        ]),
      ],
    });
  },
});

function Lesson() {
  const lesson = Route.useLoaderData();
  return (
    <LessonView key={lesson.url} lesson={lesson.view}>
      <WithReleaseSnapshot needsReleaseSnapshot={lesson.needsReleaseSnapshot}>
        <LessonBody path={lesson.path} />
      </WithReleaseSnapshot>
    </LessonView>
  );
}
