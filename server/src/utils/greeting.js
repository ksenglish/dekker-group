// Who an email to a customer says hello to (Kyle, 26/12/2026): the first word
// of the customer's Contact Name where it's set, else of the Customer Name.
// "English Family Trust" with contact "Kyle English" is "Hi Kyle", not
// "Hi English". The billed name is unchanged. Day-before reminders already
// worked this way (services/jobReminders.js).
function greetingName({ contact_name, customer_name } = {}, fallback = 'there') {
  const pick = String(contact_name || '').trim() || String(customer_name || '').trim();
  return pick.split(/\s+/)[0] || fallback;
}

module.exports = { greetingName };
