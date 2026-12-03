"""Boundary cases that would silently change the audit's ledger or LOC buckets."""
import unittest
import rust


class InventoryTests(unittest.TestCase):
    def test_inclusive_test_span_ignores_braces_in_raw_literals_and_comments(self):
        lines = ['#[cfg(test)]', 'mod tests {', '#[tokio::test]', 'async fn long() {',
                 'let _ = r###"} fn bogus() {} panic!()"###;', '/* nested /* } */ } */',
                 *(['// still in the same test'] * 246), '}', '}']
        items = rust.inspect('src/lib.rs', '\n'.join(lines))
        self.assertEqual(items['functions'], [(4,253,'tests::long',True)])
        self.assertFalse(items['sites'])

    def test_field_cfg_does_not_steal_following_production_item(self):
        items = rust.inspect('src/lib.rs', '''struct Fields {
    #[cfg(all(feature = "hooks", test))]
    probe: usize,
    live: usize,
}
#[cfg(not(test))]
fn shipping() { panic!("visible"); }
''')
        self.assertEqual(items['test_regions'], [(2,3)])
        self.assertEqual(items['sites'], [(7,'panic')])

    def test_trait_defaults_and_documented_members_are_not_gaps(self):
        items = rust.inspect('src/lib.rs', '''//! Crate contract.
/// Port contract.
#[allow(dead_code)]
pub trait Port {
    /// Required behavior.
    fn do_it(&self);
    fn defaulted(&self) { let _ = "fn extra();"; }
}
pub(crate) enum State {
    /// The first state.
    A, B { value: Vec<(i32, i32)> }, C
}
''')
        self.assertEqual(items['traits'], [[4,'Port',1,1,'pub']])
        self.assertTrue(items['crate_doc'])
        self.assertEqual({g[-1] for g in items['docs']}, {'Port::defaulted','State','State::B','State::B::value','State::C'})


if __name__ == '__main__':
    unittest.main()
