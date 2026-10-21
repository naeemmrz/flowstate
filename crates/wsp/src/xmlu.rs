use roxmltree::Node;

/// Local (namespace-free) element name.
pub fn local<'a>(n: Node<'a, '_>) -> &'a str {
    n.tag_name().name()
}

/// Attribute by local name. Attributes without a namespace win over namespaced ones.
pub fn attr<'a>(n: Node<'a, '_>, name: &str) -> Option<&'a str> {
    n.attributes()
        .find(|a| a.name() == name && a.namespace().is_none())
        .or_else(|| n.attributes().find(|a| a.name() == name))
        .map(|a| a.value())
}

pub fn attr_f64(n: Node<'_, '_>, name: &str) -> Option<f64> {
    attr(n, name)
        .and_then(|v| v.trim().parse::<f64>().ok())
        .filter(|v| v.is_finite())
}

pub fn children<'a, 'i>(
    n: Node<'a, 'i>,
    name: &'a str,
) -> impl Iterator<Item = Node<'a, 'i>> + use<'a, 'i> {
    n.children()
        .filter(move |c| c.is_element() && local(*c) == name)
}

pub fn child<'a, 'i>(n: Node<'a, 'i>, name: &str) -> Option<Node<'a, 'i>> {
    n.children().find(|c| c.is_element() && local(*c) == name)
}

/// All element children, in document order.
pub fn elements<'a, 'i>(n: Node<'a, 'i>) -> impl Iterator<Item = Node<'a, 'i>> + use<'a, 'i> {
    n.children().filter(|c| c.is_element())
}

/// `<gating:coordinate data-type:value="..."/>` and friends: the numeric `value` attributes of the
/// child elements called `name`.
pub fn values(n: Node<'_, '_>, name: &str) -> Vec<f64> {
    children(n, name)
        .filter_map(|c| attr_f64(c, "value"))
        .collect()
}

/// Deepest element nesting we accept. Real workspaces nest populations a few dozen levels; the
/// XML parser recurses per level, so a hostile file must be refused before it is parsed.
const MAX_DEPTH: usize = 256;

/// Linear scan for the maximum element depth, aware of quotes, comments, CDATA and PIs.
fn max_depth(xml: &str) -> usize {
    let b = xml.as_bytes();
    let (mut i, mut depth, mut max) = (0usize, 0usize, 0usize);
    while i < b.len() {
        if b[i] != b'<' {
            i += 1;
            continue;
        }
        let rest = &b[i..];
        if rest.starts_with(b"<!--") {
            i += find(rest, b"-->").map_or(rest.len(), |p| p + 3);
        } else if rest.starts_with(b"<![CDATA[") {
            i += find(rest, b"]]>").map_or(rest.len(), |p| p + 3);
        } else if rest.starts_with(b"<?") {
            i += find(rest, b"?>").map_or(rest.len(), |p| p + 2);
        } else if rest.starts_with(b"<!") {
            i += find(rest, b">").map_or(rest.len(), |p| p + 1);
        } else if rest.starts_with(b"</") {
            depth = depth.saturating_sub(1);
            i += find(rest, b">").map_or(rest.len(), |p| p + 1);
        } else {
            // Start tag: find the closing '>' outside quotes.
            let mut j = 1;
            let mut quote = 0u8;
            let mut prev = 0u8;
            let mut self_closing = false;
            let mut closed = false;
            while j < rest.len() {
                let c = rest[j];
                if quote != 0 {
                    if c == quote {
                        quote = 0;
                    }
                } else if c == b'"' || c == b'\'' {
                    quote = c;
                } else if c == b'>' {
                    self_closing = prev == b'/';
                    closed = true;
                    break;
                }
                prev = c;
                j += 1;
            }
            if !closed {
                break; // truncated tag: the XML parser will report it
            }
            if !self_closing {
                depth += 1;
                max = max.max(depth);
            }
            i += j + 1;
        }
    }
    max
}

fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
    hay.windows(needle.len()).position(|w| w == needle)
}

pub fn parse_doc(xml: &str) -> Result<roxmltree::Document<'_>, crate::WspError> {
    if max_depth(xml) > MAX_DEPTH {
        return Err(crate::WspError::Invalid(format!(
            "the file's XML is nested deeper than {MAX_DEPTH} levels, which no FlowJo workspace needs: it is damaged or not a workspace"
        )));
    }
    roxmltree::Document::parse(xml).map_err(|e| crate::WspError::Xml(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn depth_scan() {
        assert_eq!(max_depth("<a><b/><c><d></d></c></a>"), 3);
        assert_eq!(
            max_depth("<a x=\"<b>\" y='>'><!-- <z><z> --><![CDATA[<q><q>]]></a>"),
            1
        );
        assert_eq!(max_depth("<?xml version=\"1.0\"?><a/>"), 0);
        assert_eq!(max_depth(""), 0);
        assert_eq!(max_depth("<a><"), 1);
    }

    #[test]
    fn deep_input_is_refused() {
        let deep = format!("<r>{}{}</r>", "<a>".repeat(5000), "</a>".repeat(5000));
        assert!(matches!(parse_doc(&deep), Err(crate::WspError::Invalid(_))));
    }
}
