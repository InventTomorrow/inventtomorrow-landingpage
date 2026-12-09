import { VOICE_AGENT_PATH } from '../voice/config';

export interface PageMeta {
  path: string;
  title: string;
  description: string;
  isIndexable?: boolean;
}

// Search titles and descriptions for the fixed pages. Blog posts and legal pages take theirs from blog.ts and legal.ts.
export const PAGE_META = {
  home: {
    path: '/',
    title: 'Invent Tomorrow | More Booked Jobs From the Leads You Already Have',
    description: 'We win back the cleans you lose to missed calls, cold estimates and one time clients. Done for you, and guaranteed to pay for itself in 90 days.',
  },
  howItWorks: {
    path: '/how-it-works',
    title: 'How It Works | Invent Tomorrow',
    description: 'Review your process, approve your messages and put a follow up system in place for your cleaning business.',
  },
  services: {
    path: '/services',
    title: 'Services | Invent Tomorrow',
    description:
      'Follow up and booking systems for cleaning businesses. Inquiries answered, teams informed and less for you to chase.',
  },
  whoWeHelp: {
    path: '/who-we-help',
    title: 'Who We Help | Invent Tomorrow',
    description: 'Systems built around residential, commercial and specialist cleaning service businesses.',
  },
  about: {
    path: '/about',
    title: 'About Us | Invent Tomorrow',
    description:
      'Invent Tomorrow builds simple, reliable automation systems that make everyday work easier for cleaning businesses.',
  },
  faq: {
    path: '/faq',
    title: 'FAQ | Invent Tomorrow',
    description: 'Straight answers about follow up systems, your current tools, messages, pricing and setup.',
  },
  results: {
    path: '/results',
    title: 'Results | Invent Tomorrow',
    description: 'Measure response times, follow ups and the time saved behind each job.',
  },
  ourWork: {
    path: '/our-work',
    title: 'Our Work | Invent Tomorrow',
    description:
      'Explore our cleaning business CRM and automation work, including lead capture, estimate follow up, and clearer sales pipelines.',
  },
  freeAudit: {
    path: '/free-audit',
    title: 'Free Cleaning Business Audit | Invent Tomorrow',
    description:
      'Answer 17 quick questions about inquiries, estimates, and customer follow-ups to find where your cleaning business may be missing booking opportunities.',
  },
  freeAuditAds: {
    path: '/free-audit-ads',
    title: 'Cleaning Business Audit Questionnaire | Invent Tomorrow',
    description: 'Find where your cleaning business may be missing booking opportunities. Answer 17 quick questions about inquiries, estimates, and customer follow-ups.',
    isIndexable: false,
  },
  // A direct-visit demo: reachable on the same domain, but never listed, linked or indexed.
  voiceAgent: {
    path: VOICE_AGENT_PATH,
    title: 'Voice Agent Demo | Invent Tomorrow',
    description: 'Talk to a live AI receptionist built for cleaning businesses.',
    isIndexable: false,
  },
  contact: {
    path: '/contact',
    title: 'Schedule a Call | Invent Tomorrow',
    description: 'Talk through the calls, estimates and follow ups taking up your day.',
  },
  blog: {
    path: '/blog',
    title: 'Blog | Invent Tomorrow',
    description: 'Practical guides for cleaning business owners on missed calls, estimate follow up, reviews and repeat bookings.',
  },
  notFound: {
    path: '/404',
    title: 'Page not found | Invent Tomorrow',
    description: "This page doesn't exist.",
    isIndexable: false,
  },
} satisfies Record<string, PageMeta>;
