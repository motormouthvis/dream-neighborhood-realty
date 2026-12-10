// Central site configuration — edit brand, contact, and nav here.
export const site = {
  name: "DN Realty",
  tagline: "Find your home with confidence.",
  description:
    "DN Realty connects you with exclusive real estate opportunities and gives every listing a complete neighborhood story — powered by Dream Neighborhood.",
  url: "https://www.dreamneighborhoodrealty.com",
  email: "sales@dreamneighborhood.com",
  phone: "(772) 202-0185",
  address: "St. Lucie Village, FL",
  social: {
    instagram: "https://instagram.com",
    facebook: "https://facebook.com",
    linkedin: "https://linkedin.com",
  },
};

/** Primary header navigation (keep short — About & Contact live in the footer). */
export const nav = [
  { label: "Home", href: "/" },
  { label: "Listings", href: "/listings/" },
  { label: "Neighborhoods", href: "/neighborhoods/", matchSection: "neighborhoods" },
  { label: "Neighborhood Explorer", href: "/neighborhood-explorer/" },
  { label: "Ask Dream Neighborhood", href: "/ask-dream-neighborhood/" },
];

/** Shown in the footer Pages column after main nav links. */
export const footerSecondaryNav = [
  { label: "About", href: "/about/" },
  { label: "Contact", href: "/contact/" },
];

export const stats = [
  { value: "95%", label: "Customer satisfaction" },
  { value: "50+", label: "Licensed agents" },
  { value: "20+", label: "Years of experience" },
  { value: "38+", label: "Neighborhood data points per listing" },
];

export const propertyTypes = [
  { name: "Luxury Rentals", count: 20, icon: "key" },
  { name: "City Townhouses", count: 45, icon: "building" },
  { name: "Apartments", count: 120, icon: "apartment" },
  { name: "Industrial Spaces", count: 20, icon: "warehouse" },
  { name: "Beachfront Villas", count: 10, icon: "wave" },
  { name: "Bungalows", count: 40, icon: "home" },
  { name: "Cabins", count: 15, icon: "tree" },
];

export const testimonials = [
  {
    quote:
      "DN Realty made the entire home-buying process feel smooth and stress-free. They were responsive, knowledgeable, and always had our best interests in mind. We never felt pressured, just supported.",
    name: "Leslie Alexander",
    location: "Los Angeles, USA",
  },
  {
    quote:
      "Working with DN Realty was a great decision. They explained everything clearly, answered all of our questions, and kept us updated every step of the way. The neighborhood data on every listing sealed the deal.",
    name: "Albert Flores",
    location: "Los Angeles, USA",
  },
  {
    quote:
      "From the first showing to closing day, they were proactive, friendly, and extremely organized. It felt like they genuinely cared about finding the right fit, not just closing a deal.",
    name: "Brooklyn Simmons",
    location: "Los Angeles, CA",
  },
  {
    quote:
      "Selling our home with DN Realty was a fantastic experience. They priced it perfectly, marketed it well, and handled negotiations professionally. We closed faster than expected.",
    name: "Guy Hawkins",
    location: "Los Angeles, USA",
  },
  {
    quote:
      "If you're looking for a reliable and knowledgeable real estate team, DN Realty is it. Transparent, easy to communicate with, and incredibly helpful throughout the entire process.",
    name: "Robert Fox",
    location: "California, USA",
  },
];

export const articles = [
  {
    title: "Why neighborhood data is the new must-have on every listing",
    category: "Market Insights",
    date: "Jan 29, 2026",
    excerpt:
      "Buyers decide with their gut and their homework. Here's how surfacing hyperlocal data keeps them on your site instead of Zillow.",
    image:
      "https://images.unsplash.com/photo-1560518883-ce09059eeffa?auto=format&fit=crop&w=1100&q=80",
  },
  {
    title: "Eco-friendly homes and their growing popularity",
    category: "Sustainable Living",
    date: "Jan 29, 2026",
    excerpt:
      "From solar to smart thermostats, sustainable features are moving from nice-to-have to deal-maker for modern buyers.",
    image:
      "https://images.unsplash.com/photo-1503387762-592deb58ef4e?auto=format&fit=crop&w=1100&q=80",
  },
  {
    title: "How to sell your home quickly: expert tips for a successful sale",
    category: "Home Selling",
    date: "Jan 29, 2026",
    excerpt:
      "Pricing, staging, and storytelling. A practical playbook for getting to a strong offer faster in any market.",
    image:
      "https://images.unsplash.com/photo-1600585154340-be6161a56a0c?auto=format&fit=crop&w=1100&q=80",
  },
];
